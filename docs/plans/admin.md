# avtryon 管理后台（设计，shanshang-lead 2026-12-17）

负责人原话：「服务器里应该做个管理后台，你帮我设计，全部由你设计。」

## 给谁用、解决什么
只有负责人一个人用（以后可能加一两个帮手）。现在发邀请码、加时长要 SSH 上服务器敲命令，看不到谁在用、花了多少积分、Xmax 还剩多少。后台把这些搬到网页上：

1. 开账号、加时长、停用账号，邀请码当场显示一次
2. 看谁正在用，必要时强制停掉
3. 看 Xmax 余额、今天和最近 7 天用了多少、还能撑多久
4. 管公共衣服库（现在写死在服务器 .env 的 GARMENTS 里）
5. 看用户自己上传的衣服和人物图，能删
6. 每个操作留记录

不做：在线收费、给用户发消息、在网页上改 Xmax 密钥（密钥只放在服务器文件里，网页最多显示后 4 位）。

## 地址和部署
- 页面：`https://47.116.6.0/avtryon/admin/`，nginx 直接发静态文件 `/opt/avtryon/admin/`
- 接口：`https://47.116.6.0/avtryon/api/admin/*`，同一个 services/api 进程
- 新前端 `apps/admin`（Vue 3 + Vite + TS），样式沿用 apps/ui 的 Orca 风格主题变量，不打进 exe

## 安全（最要紧）
- 只有一个管理员身份类型。密码 scrypt 存储（N=2^15, r=8, p=1, 32 字节盐）。必须开 TOTP 二次验证（RFC 6238，30 秒，6 位，node:crypto 实现，不加依赖）
- 初次设置：服务器上运行 `admin.ts admin-setup <名字>`，生成一个一次性设置链接（30 分钟有效、只能用一次）。负责人打开链接，自己设密码、扫码绑定 TOTP。lead 和任何 bot 都不知道密码和 TOTP 密钥
- 登录态：`av_admin` cookie，HttpOnly、Secure、SameSite=Strict、Path=/avtryon/api/admin/；服务端只存哈希；12 小时无操作过期，最长 7 天
- 防 CSRF：SameSite=Strict，并且所有改动类请求必须带 `Origin` 且等于配置的 `ADMIN_ORIGIN`（https://47.116.6.0）。后台接口不发 CORS 头
- 限流：登录按 IP 每 15 分钟 5 次失败；连续 10 次失败锁 15 分钟
- 所有改动都写审计日志（谁、什么时候、做了什么、对象、IP）；日志里不写密码、邀请码、token、密钥
- 页面加安全头：CSP（只允许自己）、X-Frame-Options DENY、Referrer-Policy no-referrer

## 数据（db.ts 新增，CREATE TABLE IF NOT EXISTS + 必要的 ALTER）
- `account` 加 `note TEXT`、`disabled_at INTEGER`
- `admin_user`(id, name UNIQUE, password_hash, totp_secret, created_at, last_login_at)
- `admin_setup`(token_hash PK, name, expires_at, used_at)
- `admin_session`(token_hash PK, admin_id, created_at, last_seen_at, ip)
- `admin_login_fail`(ip, at)
- `audit_log`(id, at, admin_id, action, target, detail JSON, ip)
- `catalog_garment`(id, name, kind top|bottom|dress, url, sort, enabled, created_at)：公共衣服库。首次启动时如果为空，就把 .env 的 GARMENTS 导进来；之后以表为准
- `session` 加 `revoked_at INTEGER`：管理员强制停止
- `points_snapshot`(at, balance)：每 10 分钟记一次 Xmax 余额，用来画走势和估算还能用多久

## 行为变化
- 停用账号：不能登录、不能取票据；正在进行的会话下一次心跳返回 403，服务端用这次心跳带来的票据密钥向上游发 DELETE（不用存任何密钥），≤ 10 秒停掉
- 强制停止某个会话：同上，只针对这一个会话
- `/api/garments` 和 relay 白名单改读 `catalog_garment`（enabled=1），不再读 config.garments

## 接口（契约在 `services/api/src/admin/contract.ts`，前后端都以它为准）
见 contract.ts 的 `AdminApi`。所有接口在 `/api/admin/` 下，除 `setup`、`login`、`me` 外都要求登录。

## 页面（apps/admin）
侧栏：概览、账号、会话、衣服库、用户上传、日志、设置。顶部右侧：管理员名、退出。
- 概览：Xmax 余额和走势（7 天）、按最近 24 小时消耗估算还能用多久、正在进行的会话数、今天和 7 天用量、最近 10 条操作
- 账号：表格（名字、备注、剩余时长、最近使用、状态），新建（名字、时长、备注）后弹窗显示邀请码一次并提供复制；加减时长；停用/启用；重置邀请码（同样只显示一次）；点进去看该账号的会话和上传
- 会话：正在进行（账号、开始时间、已用时长、模型实例），强制停止；最近 200 条历史
- 衣服库：卡片列表，上传图片（名字、类型），改名、改类型、排序、停用/启用
- 用户上传：按账号筛选，衣服和人物图缩略图，删除
- 日志：审计日志，可按操作类型筛选
- 设置：模型、单次临时密钥上限、Xmax 地址主机名、密钥后 4 位（只读）；修改密码（要旧密码 + TOTP）

## 分工（kh feature / multi-phase）
1. 阻塞第一步（lead）：本文、contract.ts、数据表、`admin/index.ts` 路由骨架（全部 501）、app.ts 接入一行
2. 并行：
   - W10 后端 A：认证（setup、login、logout、me、改密码）、会话中间件、审计、限流、安全头、CLI `admin-setup`
   - W11 后端 B：账号、会话（含强制停止和心跳 403）、衣服库（含迁移和 relay 白名单改读表）、用户上传、概览、余额快照
   - W12 前端：apps/admin 全部页面，用按 contract.ts 写的假接口开发和测试
3. 合并后：shanshang-dev 对认证做对抗式审查（kh-interrogate 的思路，只认能跑出来的问题）；shanshang-qa 按本文逐条验收；lead 部署、创建一次性设置链接给负责人

## 没证明的
- TOTP 在负责人手机上的认证器能不能正常扫码：要他自己试
- 余额走势的估算准不准：要攒几天快照
