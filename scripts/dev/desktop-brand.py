"""Check desktop display copy without matching the registered camera or storage keys."""
import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = ROOT / 'apps/ui'
HOST = ROOT / 'apps/host'
SLOTS = ('<title>{}</title>', '<span>{}</span>', '关于 {}<', '后 {} 会', '打开 {} 桌面版',
         '在 {}「设置」', '先开 {}，', '确认 {} 桌面版', '重启 {} 桌面版', '{} 服务',
         'Text = "{}";', '回到 {} 点', '<Product>{}</Product>')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old')
    parser.add_argument('new')
    parser.add_argument('--recording-prefix')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    counts = {'ui': 0, 'host': 0}
    files = [UI / 'index.html', *UI.glob('src/**/*.vue'), *UI.glob('src/**/*.ts'),
             *HOST.glob('*.cs'), *HOST.glob('*.csproj')]
    slots = {slot: args.new for slot in SLOTS}
    if args.recording_prefix:
        slots['link.download = `{}-${{stamp()}}'] = args.recording_prefix
    for path in sorted(files):
        if not path.is_file():
            continue
        original = path.read_bytes().decode('utf-8')
        text = original
        for slot, replacement in slots.items():
            target = slot.format(args.old)
            if n := text.count(target):
                print(path.relative_to(ROOT), n, target)
                text = text.replace(target, slot.format(replacement))
                counts[path.relative_to(ROOT).parts[1]] += n
        if text != original and args.apply:
            path.write_bytes(text.encode('utf-8'))
    print(counts)
    return int(any(counts.values()) and not args.apply)


if __name__ == '__main__':
    raise SystemExit(main())
