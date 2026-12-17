import type { ConsentItem } from './consent';

// Drafts until legal signs them off. texts.test.ts pins the text of each version, so new text needs a new version.
export const CONSENT_VERSION = '2026-12-17-draft-1';

export type ConsentDocument = { readonly title: string; readonly checkbox: string; readonly paragraphs: readonly string[] };

const DRAFT = '本文是草案，正式内容以法务定稿为准。';

export const DOCUMENTS: Record<ConsentItem, ConsentDocument> = {
  terms: {
    title: '服务协议（草案）',
    checkbox: '我已阅读并同意《服务协议》',
    paragraphs: [
      DRAFT,
      'avtryon 对你的摄像头画面做实时换装，再通过虚拟摄像头「avtryon Camera」把画面交给会议、通话和直播软件。',
      '交给其他软件的每一帧画面都带有「AI 合成」标识，标识始终显示，任何设置都不能改变。',
      '你不得用 avtryon 冒充他人、制作或传播违法信息，也不得在对方不知情时使用他人的人脸或形象。',
      '换装按使用时长计费，价格和扣费规则以购买页面为准。',
    ],
  },
  privacy: {
    title: '隐私政策（草案）',
    checkbox: '我已阅读并同意《隐私政策》',
    paragraphs: [
      DRAFT,
      '我们处理的信息：摄像头画面（换装时实时发送到云端换装服务，生成的换装画面再传回你的电脑）、账号和计费记录、本机诊断日志。',
      '云端换装服务由第三方服务商提供。画面在服务商处是否留存、留存多久，以法务与服务商核实后写入本政策的条款为准。',
      '本机诊断日志只记录版本号、耗时、帧数和错误码，不含画面、声音、账号或密钥，只保存在你的电脑上，最多 7 天。',
      '你可以随时在「设置」里撤回同意，撤回后摄像头立即关闭。',
    ],
  },
  face: {
    title: '人脸信息单独同意',
    checkbox: '我单独同意 avtryon 拍摄并处理含有我人脸的画面',
    paragraphs: [
      '人脸属于敏感个人信息。换装需要拍摄含有你人脸的画面，并实时发送到云端换装服务处理。',
      '只有单独勾选这一项，avtryon 才会打开摄像头。',
      '如果画面里有其他人，或者你要使用别人的照片、形象，请先取得对方同意。',
      '你可以随时在「设置」里撤回，撤回后摄像头立即关闭。',
    ],
  },
};
