import type { AgentMechaRole } from './mecha-parts.js';

/** 10 位官方数字员工在原型 team-art.js / auth.html 中的固定角色索引（已移除退役的 growth_trial） */
export const MECHA_ROLE_INDEX: Readonly<Record<AgentMechaRole, number>> = {
  orchestrator: 0,
  acquisition: 1,
  legal: 2,
  wecom_basic: 3,
  geo: 4,
  radar: 5,
  voice_outbound: 7,
  live_host: 8,
  multi_store_brain: 9,
  private_skill: 10,
};

const HEAD_TILTS = [-0.065, 0.09, -0.04, 0.08, -0.08, -0.04, 0.1] as const;

interface DrawCtx {
  readonly c: CanvasRenderingContext2D;
  readonly tok: (name: string) => string;
  readonly blue: string;
  readonly light: string;
  readonly enamel: CanvasGradient;
  grad: (x: number, y: number, u: number, v: number, ...colors: string[]) => CanvasGradient;
  pearl: (x: number, y: number, r: number) => CanvasGradient;
  oval: (x: number, y: number, a: number, b: number, s: string | CanvasGradient, e?: string, w?: number) => void;
  box: (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number | number[],
    s: string | CanvasGradient,
    e?: string,
    l?: number,
  ) => void;
  line: (p: string, s: string | CanvasGradient, w: number) => void;
  shape: (p: string, s: string | CanvasGradient, e?: string, w?: number) => void;
  rot: (x: number, y: number, t: number, fn: () => void) => void;
}

function createDrawCtx(canvas: HTMLCanvasElement, c: CanvasRenderingContext2D, k: number): DrawCtx {
  const styles = getComputedStyle(canvas);
  const tok = (name: string): string => styles.getPropertyValue(`--ref-mecha-${name}`).trim() || 'transparent';
  const blue = tok(`r${k}-blue`);
  const light = tok(`r${k}-light`);

  const grad = (x: number, y: number, u: number, v: number, ...colors: string[]) => {
    const g = c.createLinearGradient(x, y, u, v);
    colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s));
    return g;
  };
  const pearl = (x: number, y: number, r: number) => {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    const stops = [0, 0.4, 0.68, 0.94, 1];
    stops.forEach((pos, i) => g.addColorStop(pos, tok(`pearl-${i}`)));
    return g;
  };
  const fill = (s: string | CanvasGradient, edge?: string, w?: number) => {
    c.fillStyle = s;
    c.fill();
    if (edge) {
      c.strokeStyle = edge;
      c.lineWidth = w || 1;
      c.stroke();
    }
  };
  const oval = (x: number, y: number, a: number, b: number, s: string | CanvasGradient, e?: string, w?: number) => {
    c.beginPath();
    c.ellipse(x, y, a, b, 0, 0, Math.PI * 2);
    fill(s, e, w);
  };
  const box = (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number | number[],
    s: string | CanvasGradient,
    e?: string,
    l?: number,
  ) => {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    fill(s, e, l);
  };
  const line = (p: string, s: string | CanvasGradient, w: number) => {
    c.strokeStyle = s;
    c.lineWidth = w;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.stroke(new Path2D(p));
  };
  const shape = (p: string, s: string | CanvasGradient, e?: string, w?: number) => {
    c.beginPath();
    const path = new Path2D(p);
    c.fillStyle = s;
    c.fill(path);
    if (e) {
      c.lineWidth = w || 1;
      c.strokeStyle = e;
      c.stroke(path);
    }
  };
  const rot = (x: number, y: number, t: number, fn: () => void) => {
    c.save();
    c.translate(x, y);
    c.rotate(t);
    fn();
    c.restore();
  };

  const enamel = grad(60, 30, 134, 125, light, blue, tok('enamel-deep'));
  return { c, tok, blue, light, enamel, grad, pearl, oval, box, line, shape, rot };
}

/** 底部柔影、左右机械臂（总管家右手挥手）与白瓷胸甲能量核心 */
function drawBody(d: DrawCtx, k: number): void {
  const { c, tok, light, enamel, grad, pearl, oval, box, line, shape, rot } = d;
  c.save();
  c.filter = 'blur(5px)';
  oval(100, 181, 46, 7, tok('shadow-ground'));
  c.restore();

  for (const j of [-1, 1]) {
    rot(99 + j * 42, 143, j === 1 && k === 0 ? -1.24 : -j * 0.42, () => {
      box(-12, -9, 25, 41, 13, grad(-13, 0, 14, 0, tok('arm-0'), tok('arm-1'), tok('arm-2')), tok('arm-edge'));
      line('M-11 9 L-6 13 H7 L12 9', tok('arm-seam'), 1);
      box(-9, 15, 18, 3, 1, tok('arm-slot'));
      box(-4, 15, 8, 2, 1, light);
      box(-10, 20, 21, 7, 4, enamel);
      oval(0, 31, 9, 8, pearl(-3, 27, 14));
    });
  }

  shape('M66 127 Q101 110 136 127 L132 162 Q128 183 100 183 Q72 182 68 164 Z', pearl(88, 145, 51), tok('torso-edge'));
  oval(100, 137, 33, 9, tok('neck-shadow'));
  box(84, 149, 33, 15, 7, grad(80, 148, 103, 167, tok('chest-0'), tok('chest-1')));
  line('M69 147 L80 158 L87 173 H113 L120 158 L131 147', tok('chest-line'), 1.2);
  oval(100, 158, 12, 12, enamel, tok('white'), 1.5);
  oval(100, 158, 8, 8, tok('core-inner'), light, 1.6);
  oval(100, 158, 4, 4, light);
  for (const j of [-1, 1]) {
    for (let n = 0; n < 3; n++) box(98 + j * (17 + n * 3), 150, 2, 5, 1, tok('vent'));
  }
}

/** 头部外壳、立体耳麦、玻璃面罩 HUD、发光双眼（含眨眼）与微笑 */
function drawHeadBase(d: DrawCtx, k: number, blink: number): void {
  const { c, tok, blue, light, enamel, grad, pearl, oval, box, line, shape, rot } = d;
  if (k === 0) {
    line('M100 36 L100 19', tok('antenna-stem'), 4);
    oval(100, 15, 8, 8, grad(94, 9, 106, 21, tok('antenna-tip'), blue));
    oval(98, 12, 3, 2, tok('white-soft'));
  }
  if (k === 6) {
    for (const j of [-1, 1]) {
      rot(100 + j * 43, 39, j * 0.38, () => {
        box(-10, -23, 20, 39, 9, enamel);
        box(-5, -18, 10, 22, 5, light);
      });
    }
  }
  for (const j of [-1, 1]) {
    const x = 100 + 66 * j;
    box(x - 14, 63, 28, 50, 13, grad(0, 64, 0, 116, tok('white'), tok('ear-1'), tok('ear-2')));
    box(x - 12 + j * 4, 68, 24, 39, 11, enamel);
    box(x - 3 + j * 7, 77, 6, 21, 3, light);
  }

  c.shadowColor = tok('shadow-head');
  c.shadowBlur = 14;
  c.shadowOffsetY = 7;
  const shell =
    k === 2
      ? 'M35 73 Q36 34 83 31 L119 31 Q162 33 165 72 L163 106 Q159 136 115 138 L80 137 Q39 133 35 101 Z'
      : 'M34 84 C34 39 65 29 101 29 C145 29 166 46 166 85 C166 124 148 139 100 139 C53 139 34 124 34 84 Z';
  shape(shell, pearl(76, 50, 101), tok('shell-edge'), 1.3);
  c.shadowColor = 'transparent';
  c.shadowBlur = 0;
  c.shadowOffsetY = 0;

  line('M48 54 Q65 26 116 33', tok('white-hi'), 3);
  shape(
    'M48 83 C49 59 68 52 107 52 C145 52 158 64 157 90 C156 117 141 124 106 124 C65 124 46 118 48 83Z',
    grad(0, 55, 0, 123, tok('bezel-0'), tok('bezel-1'), tok('white')),
    tok('bezel-edge'),
    1,
  );
  box(
    51,
    56,
    103,
    65,
    [30, 29, 28, 30],
    grad(52, 55, 69, 120, tok('visor-0'), tok('visor-1'), tok('visor-2'), tok('visor-3')),
    tok('visor-rim'),
    1.5,
  );
  shape('M56 81 Q57 57 90 58 L118 58 Q133 58 141 65 Q92 60 56 81', tok('white-glare'));
  line('M54 66 L42 63 M150 66 L160 61 M63 121 L56 128 M141 120 L148 129 M75 32 L84 43 H116 L125 32', tok('seam'), 1);
  box(91, 38, 18, 3, 1.5, tok('brow-bg'));
  box(95, 38, 10, 2, 1, light);
  line(
    'M65 64 Q71 59 83 59 H124 Q139 59 145 69 M56 101 Q61 117 80 118 H126 Q143 118 150 101',
    tok('hud-line'),
    1.3,
  );
  for (let n = 0; n < 4; n++) {
    for (const x of [59, 144]) box(x, 84 + n * 3, 4, 1, 0.5, tok('hud-tick'));
  }

  c.shadowColor = light;
  c.shadowBlur = 14;
  for (const x of [84, 125]) {
    if (k === 6 || k === 3) {
      // 企微客服与体验员工的弯弯笑眼：眨眼时平滑压平为闭眼线，再弹回笑眼
      const arc = -14 * (1 - blink);
      line(`M${x - 8} ${91 - 2 * blink} q8 ${arc} 16 0`, light, Math.max(2.5, 6 - 2.5 * blink));
    } else if (k === 2) {
      // AI 法务官镜片后的横向电子眼：眨眼时平滑收窄闭合
      box(x - 7, 83 + 4 * blink, 15, Math.max(2, 9 - 7 * blink), 4, light);
    } else {
      box(x - 5, 77 + 9 * blink, 11, 21 - 18 * blink, 6, grad(0, 77, 0, 98, tok('eye-top'), light));
    }
  }
  if (k === 0 || k === 3 || k === 6) line('M99 101 q6 6 12 0', light, 3);
  c.shadowColor = 'transparent';
  c.shadowBlur = 0;
}

/** 10 位专项数字员工专属装备（帽子/眼镜盾徽/耳麦/护目镜/放大镜/声波/摄像头/三叉天线/皇冠） */
function drawRoleAccessory(d: DrawCtx, k: number, blink: number): void {
  const { tok, blue, light, enamel, grad, oval, box, line, shape } = d;
  if (k === 1) {
    shape('M31 65 C40 12 139 14 164 60 Q111 40 31 65', grad(66, 20, 81, 58, tok('cap-top'), blue));
    shape('M38 61 Q110 32 174 55 Q183 61 165 65 Q120 54 38 68Z', enamel, tok('cap-edge'));
    line('M93 41 L102 34 L111 39', tok('cap-chevron'), 3);
  } else if (k === 2) {
    for (const x of [83, 126]) box(x - 19, 73, 38, 29, 10, tok('glass-fill'), tok('glass-edge'), 2);
    line('M102 82 L107 82', tok('glass-edge'), 2);
    shape('M91 34 L102 31 L113 34 Q113 47 102 51 Q91 47 91 34', enamel);
    line('M98 40 l3 3 6 -7', tok('white'), 2);
  } else if (k === 3) {
    line('M26 91 C18 3 174 2 175 83', blue, 8);
    line('M25 89 Q18 132 80 119', tok('mic-boom'), 5);
    box(68, 113, 24, 12, 7, enamel);
  } else if (k === 4) {
    box(45, 68, 118, 38, 15, grad(45, 68, 140, 98, tok('goggle-0'), tok('goggle-1'), tok('goggle-2')), tok('goggle-edge'), 2);
    line('M60 74 h31', tok('goggle-hi'), 2);
    line('M47 51 Q74 22 119 36', blue, 5);
  } else if (k === 5) {
    line('M48 52 L31 23', blue, 5);
    oval(30, 21, 7, 7, enamel);
    oval(126, 87, 22, 22, tok('lens-fill'), light, 3);
    oval(126, 87, 16, 16, 'transparent', tok('lens-ring'));
    line('M142 103 l16 15', blue, 6);
  } else if (k === 7) {
    const heights = [8, 19, 28, 19, 8];
    for (let i = -2; i <= 2; i++) {
      const baseH = heights[i + 2] ?? 8;
      const h = Math.max(4, baseH * (1 - 0.35 * blink));
      box(95 + i * 8, 92 - h / 2, 4, h, 2, light);
    }
    line('M158 57 Q189 83 166 119 L136 124', blue, 5);
    box(125, 119, 19, 9, 4, enamel);
  } else if (k === 8) {
    box(70, 19, 60, 25, 9, enamel);
    oval(101, 31, 10, 10, tok('cam-lens'), light, 2);
    oval(98, 28, 3, 3, tok('white'));
    for (const x of [68, 145]) oval(x, 101, 6, 3, tok('blush'));
  } else if (k === 9) {
    for (const x of [68, 100, 132]) {
      line(`M100 46 L${x} 24`, blue, 3);
      oval(x, 22, 7, 7, enamel);
      oval(x - 1, 20, 2, 2, tok('white'));
    }
    line('M62 107 L76 100 L93 109 L112 96 L134 106', light, 1.6);
  } else if (k === 10) {
    shape('M68 19 L86 34 L100 12 L116 34 L134 19 L125 48 L76 48Z', enamel, tok('crown-edge'), 2);
    oval(100, 35, 4, 4, tok('white'));
  }
}

/**
 * 1:1 复刻冻结原型 auth.html / team-art.js 的 480×480 Canvas 3D 珠光机甲绘制函数
 * @param canvas 目标画布
 * @param role 角色编码
 * @param face 水平朝向（1 默认向右，-1 镜像）
 * @param blink 眨眼进度 0（睁眼）~ 1（闭眼）
 * @param lift 轻抬头进度 0（静息）~ 1（悬停/聚焦/唤醒）
 */
export function paintMechaCanvas(
  canvas: HTMLCanvasElement,
  role: AgentMechaRole,
  face: 1 | -1 = 1,
  blink = 0,
  lift = 0,
): void {
  if (typeof Path2D === 'undefined') return;
  const c = canvas.getContext('2d');
  if (!c || typeof c.roundRect !== 'function') return;

  const k = MECHA_ROLE_INDEX[role];
  canvas.width = 480;
  canvas.height = 480;
  c.scale(2.4, 2.4);

  const d = createDrawCtx(canvas, c, k);
  c.save();
  c.translate(100, 0);
  c.scale(face, 1);
  c.translate(-100, 0);

  drawBody(d, k);
  const clampedLift = Math.max(0, Math.min(1, lift));
  const baseTilt = HEAD_TILTS[k] ?? 0;
  d.rot(100, 91 - 3.5 * clampedLift, baseTilt * (1 - 0.55 * clampedLift) - 0.03 * clampedLift, () => {
    c.translate(-100, -91);
    drawHeadBase(d, k, blink);
    drawRoleAccessory(d, k, blink);
  });

  c.restore();
}
