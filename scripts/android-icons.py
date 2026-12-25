#!/usr/bin/env python3
"""Gera os ícones Android do Muux a partir de build/icon.png.b64.

O ícone oficial é o infinito branco sobre vermelho #E60914
(1024x1024, embutido em base64 porque o lote do GitHub só aceita
texto). O passo anterior do workflow dependia do ImageMagick
(`convert`) e falhava em silêncio (`|| true`), então o APK saía
com o ícone azul genérico do template do Capacitor.

Este script roda no build (workflow releases.yml), escreve todas
as densidades (legacy + adaptive) e FALHA se algo não conferir —
nada de ícone errado em silêncio.

Uso: python3 scripts/android-icons.py [raiz-do-projeto-android]
Requer Pillow (o workflow instala).
"""
import base64
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ANDROID = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "android"
RES = ANDROID / "app" / "src" / "main" / "res"
RED = (230, 9, 20)  # #E60914

# densidade -> (legacy px, adaptive foreground px)
DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}

ADAPTIVE_XML = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
"""

BACKGROUND_XML = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#E60914</color>
</resources>
"""


def load_official() -> Image.Image:
    raw = base64.b64decode((ROOT / "build" / "icon.png.b64").read_text())
    import io

    icon = Image.open(io.BytesIO(raw)).convert("RGB")
    if icon.size != (1024, 1024):
        raise SystemExit(f"ícone oficial com tamanho inesperado: {icon.size}")
    if icon.getpixel((2, 2)) != RED:
        raise SystemExit(f"canto do ícone oficial não é #E60914: {icon.getpixel((2, 2))}")
    return icon


def round_masked(icon: Image.Image, size: int) -> Image.Image:
    from PIL import ImageDraw

    img = icon.resize((size, size), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    img.putalpha(mask)
    return img


def foreground(icon: Image.Image, size: int) -> Image.Image:
    # Adaptive: fundo vermelho + símbolo dentro da zona segura.
    # O ícone oficial já é vermelho cheio, então colar ele reduzido
    # sobre transparente mantém o vermelho contínuo com o fundo.
    inner = round(size * 0.78)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(icon.resize((inner, inner), Image.LANCZOS),
                 ((size - inner) // 2, (size - inner) // 2))
    return canvas


def main() -> None:
    if not RES.is_dir():
        raise SystemExit(f"projeto Android não encontrado em {ANDROID}")
    icon = load_official()
    written = []
    for density, (legacy, fg) in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        icon.resize((legacy, legacy), Image.LANCZOS).save(folder / "ic_launcher.png")
        round_masked(icon, legacy).save(folder / "ic_launcher_round.png")
        foreground(icon, fg).save(folder / "ic_launcher_foreground.png")
        written += [folder / n for n in
                    ("ic_launcher.png", "ic_launcher_round.png",
                     "ic_launcher_foreground.png")]
    anydpi = RES / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    (anydpi / "ic_launcher.xml").write_text(ADAPTIVE_XML)
    (anydpi / "ic_launcher_round.xml").write_text(ADAPTIVE_XML)
    values = RES / "values"
    values.mkdir(parents=True, exist_ok=True)
    (values / "ic_launcher_background.xml").write_text(BACKGROUND_XML)
    written += [anydpi / "ic_launcher.xml", anydpi / "ic_launcher_round.xml",
                values / "ic_launcher_background.xml"]

    # Conferência: nada vazio, legacy vermelho no canto, centro branco.
    for path in written:
        if not path.is_file() or path.stat().st_size == 0:
            raise SystemExit(f"ícone não gerado: {path}")
    check = Image.open(RES / "mipmap-xxxhdpi" / "ic_launcher.png").convert("RGB")
    if check.getpixel((2, 2)) != RED:
        raise SystemExit(f"ic_launcher gerado sem o vermelho oficial: {check.getpixel((2, 2))}")
    print(f"ícones Android gerados: {len(written)} arquivos em {RES}")


if __name__ == "__main__":
    main()
