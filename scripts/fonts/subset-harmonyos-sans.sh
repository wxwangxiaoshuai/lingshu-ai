#!/usr/bin/env bash
# 灵枢 AI：HarmonyOS Sans SC 子集化脚本（一次性离线生成，产物入库，CI 不执行）
#
# 为什么：官方原版 TTF 每字重约 8.2 MB，登录页首访不可接受；按 GB2312 常用字切片 + WOFF2 压缩后体积降到约 1/15。
# 许可注意：官方许可条款 2.2)「不得修改字体」。子集化 / 格式转换属于处理行为，已由负责人于 2026-12-03 决定采用；
#           上线前须取得华为对网页子集化嵌入场景的确认（见 mai-specs/986 技术方案 RK-11）。官方原版文件与许可文本须一并保留。
#
# 用法：
#   1) 下载官方包并解压：https://developer.huawei.com/images/download/general/HarmonyOS-Sans.zip
#   2) bash scripts/fonts/subset-harmonyos-sans.sh "<解压目录>/HarmonyOS Sans/HarmonyOS_Sans_SC"
# 依赖：python3 + fonttools + brotli（pip3 install fonttools brotli）
set -euo pipefail

SRC_DIR="${1:?请传入官方 HarmonyOS_Sans_SC 目录}"
OUT_DIR="$(cd "$(dirname "$0")/../.." && pwd)/packages/ui/src/fonts/harmonyos-sans-sc"
TMP="$(mktemp -d)"
mkdir -p "$OUT_DIR"

# 字符集：切片 1 = GB2312 符号区 + 一级汉字（3755，覆盖日常文案）+ ASCII + 常用标点
#         切片 2 = GB2312 二级汉字（3008，低频字，页面出现时才下载）
python3 - "$TMP" <<'PY'
import sys
tmp = sys.argv[1]
def rows(r0, r1):
    out = []
    for hi in range(0xA0 + r0, 0xA0 + r1 + 1):
        for lo in range(0xA1, 0xFF):
            try:
                out.append(bytes([hi, lo]).decode('gb2312'))
            except UnicodeDecodeError:
                pass
    return out
sym = rows(1, 9)
l1 = rows(16, 55)
l2 = rows(56, 87)
base = [chr(c) for c in range(0x20, 0x7F)]
extra = [chr(c) for c in list(range(0x2000, 0x2070)) + list(range(0x3000, 0x3040)) + list(range(0xFF00, 0xFFF0))]
def dump(name, chars):
    u = sorted({ord(c) for c in chars})
    open(f'{tmp}/{name}.txt', 'w').write(','.join(f'U+{x:04X}' for x in u))
    print(name, len(u))
dump('l1', sym + l1 + base + extra)
dump('l2', l2)
PY

for W in Regular Medium Bold; do
  for S in l1 l2; do
    pyftsubset "$SRC_DIR/HarmonyOS_Sans_SC_${W}.ttf" \
      --unicodes-file="$TMP/${S}.txt" --flavor=woff2 \
      --layout-features='*' --no-hinting --desubroutinize \
      --output-file="$OUT_DIR/HarmonyOSSansSC-${W}.${S}.woff2"
  done
done
cp "$SRC_DIR/LICENSE.txt" "$OUT_DIR/LICENSE.txt"

# 生成 @font-face CSS：每个字重 × 2 个切片，unicode-range 合并连续区间（浏览器只会下载页面用到字符所在的切片）
python3 - "$TMP" "$OUT_DIR" <<'PY'
import sys
tmp, out = sys.argv[1], sys.argv[2]
def merge(name):
    cps = sorted(int(x[2:], 16) for x in open(f'{tmp}/{name}.txt').read().split(','))
    ranges, start, prev = [], cps[0], cps[0]
    for c in cps[1:]:
        if c != prev + 1:
            ranges.append((start, prev)); start = c
        prev = c
    ranges.append((start, prev))
    return ','.join(f'U+{a:X}' if a == b else f'U+{a:X}-{b:X}' for a, b in ranges)
weights = [('Regular', '400'), ('Medium', '500 600'), ('Bold', '700')]
css = ['/* 由 scripts/fonts/subset-harmonyos-sans.sh 生成，勿手改。HarmonyOS Sans 版权与许可见同目录 LICENSE.txt */']
for w, weight in weights:
    for s in ('l1', 'l2'):
        css.append(f'@font-face{{font-family:"HarmonyOS Sans SC";font-weight:{weight};font-style:normal;font-display:swap;'
                   f'src:url("./HarmonyOSSansSC-{w}.{s}.woff2") format("woff2");unicode-range:{merge(s)}}}')
open(f'{out}/harmonyos-sans-sc.css', 'w').write('\n'.join(css) + '\n')
PY
ls -la "$OUT_DIR"
