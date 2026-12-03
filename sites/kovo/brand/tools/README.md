# Rebuilding the KOVO logo

The letters are traced from the owner's original logo (`glyphs.json`), so the font stays the same.

```bash
cd sites/kovo/brand/tools
python gen.py glyphs.json out          # logo.svg, kovo-logo.svg, kovo-logo-full.svg, icon.svg, icon-maskable.svg
bash render.sh "$(pwd -W)/out/logo.svg" out/logo.png 1677 322
bash render.sh "$(pwd -W)/out/icon.svg" out/icon-512.png 512 512
python dots.py out                     # logo-dots.svg, icon-dots.svg (the "connecting" dotted logo)
```
Colours: red `#d70015`, green `#16a34a`, grey text `#4b5563`. Needs Python with numpy, pillow (trace.py also opencv, scipy).
