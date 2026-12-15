import { FRAME, UI_FONT } from './layout';

// Full-frame pictures shown instead of a person. The test card has direction words and a counter that changes every
// frame. The connecting card shows before the first try-on frame. The paused card shows when try-on dropped and the
// original picture may not be shown.
export type Card = 'test' | 'connecting' | 'paused';

const BACKGROUND = '#101114';

export function drawCard(ctx: CanvasRenderingContext2D, card: Card, tick: number): void {
  switch (card) {
    case 'test':
      return drawTest(ctx, tick);
    case 'connecting':
      return drawMessage(ctx, '正在连接换装服务…', '马上就好，对方现在看到的是这张卡', tick);
    case 'paused':
      return drawMessage(ctx, '画面已暂停', '换装画面中断，没有输出原始画面', null);
  }
}

function drawTest(ctx: CanvasRenderingContext2D, tick: number): void {
  const { width: w, height: h } = FRAME;
  ctx.fillStyle = '#1d2733';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#33465c';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = 80; x < w; x += 80) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = 80; y < h; y += 80) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.stroke();

  // Direction words make a mirrored, flipped or rotated picture obvious at a glance on the far end.
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold 48px ${UI_FONT}`;
  ctx.fillText('上', w / 2, 60);
  ctx.fillText('下', w / 2, h - 60);
  ctx.fillText('左', 60, h / 2);
  ctx.fillText('右', w - 60, h / 2);
  ctx.textAlign = 'left';
  ctx.font = `bold 28px ${UI_FONT}`;
  ctx.fillText('左上角', 24, 40);

  // The counter changes every frame, so a frozen picture is obvious too.
  ctx.textAlign = 'center';
  ctx.font = 'bold 160px Consolas, ui-monospace, monospace';
  ctx.fillText(String(tick % 100000).padStart(5, '0'), w / 2, h / 2);
  ctx.fillStyle = '#8ab4f8';
  ctx.fillRect((tick * 8) % w, h - 150, 80, 16);
}

function drawMessage(ctx: CanvasRenderingContext2D, title: string, detail: string, spinnerTick: number | null): void {
  const { width: w, height: h } = FRAME;
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e6e6e6';
  ctx.font = `bold 52px ${UI_FONT}`;
  ctx.fillText(title, w / 2, h / 2 - 20);
  ctx.fillStyle = '#9aa0a6';
  ctx.font = `26px ${UI_FONT}`;
  ctx.fillText(detail, w / 2, h / 2 + 50);
  if (spinnerTick === null) return;
  const lit = Math.floor(spinnerTick / 4) % 8;
  for (let i = 0; i < 8; i += 1) {
    const angle = (i / 8) * Math.PI * 2;
    ctx.fillStyle = i === lit ? '#8ab4f8' : '#3c4043';
    ctx.beginPath();
    ctx.arc(w / 2 + Math.cos(angle) * 40, h / 2 - 130 + Math.sin(angle) * 40, 8, 0, Math.PI * 2);
    ctx.fill();
  }
}
