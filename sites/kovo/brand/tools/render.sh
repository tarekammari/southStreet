# render.sh <svg> <png> <w> <h>
# Renders an SVG to a PNG of exact size with headless Chrome (Windows / Git Bash).
C="/c/Program Files/Google/Chrome/Application/chrome.exe"; S="$(cd "$(dirname "$0")" && pwd -W)"
n=$RANDOM
timeout 60 "$C" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --user-data-dir="$S/p$n" --default-background-color=00000000 --virtual-time-budget=2000 --window-size=2200,1400 "--screenshot=$S/r$n.png" "file:///$S/wrap.html?src=file:///$1&w=$3&h=$4" >/dev/null 2>&1
python -c "from PIL import Image; Image.open(r'$S/r$n.png').crop((0,0,$3,$4)).save(r'$2')"
rm -rf "$S/p$n" "$S/r$n.png"
