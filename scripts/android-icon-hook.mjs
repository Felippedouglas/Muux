// Ícone Android sem depender do workflow: roda no hook
// `capacitor:sync:after` (package.json), ou seja, em qualquer
// build que faça `cap sync` — inclusive o workflow antigo do
// GitHub, que não chamava scripts/android-icons.py e entregava o
// ícone azul genérico do template.
//
// Gera o adaptive icon (API 26+, o que os aparelhos atuais usam)
// como vetor: fundo vermelho #E60914 + infinito branco recortado
// de verdade (stroke com dasharray, igual ao symbol.svg oficial).
// Também apaga os mipmap PNG genéricos do template para nenhum
// launcher cair neles. Sem dependências: só texto XML.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const res = path.join(root, "android", "app", "src", "main", "res");
if (!fs.existsSync(res)) {
  console.log("android-icon-hook: sem projeto Android, nada a fazer");
  process.exit(0);
}

// Infinito oficial (src-tauri/icons/icon.png) em viewport 512.
// Escala 0.62: o infinito é largo e, maior que isso, as pontas
// saem da zona segura do adaptive icon (72 de 108dp) e ficam
// cortadas/grudadas na máscara circular — era o defeito visto
// na notificação/tela de bloqueio. Com 0.62 ele cabe inteiro,
// com respiro, igual ao ícone oficial.
const FOREGROUND = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="512" android:viewportHeight="512">
    <group android:scaleX="0.62" android:scaleY="0.62"
        android:translateX="97" android:translateY="97">
        <path
            android:pathData="M176,176c-52,0 -94,36 -94,80s42,80 94,80c70,0 106,-160 176,-160 52,0 94,36 94,80s-42,80 -94,80c-70,0 -106,-160 -176,-160Z"
            android:strokeWidth="58"
            android:strokeColor="#FFFFFF"
            android:strokeLineCap="butt"
            android:fillColor="#00000000" />
    </group>
</vector>
`;

const ADAPTIVE = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;

const BACKGROUND = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#E60914</color>
</resources>
`;

function write(rel, content) {
  const file = path.join(res, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

const written = [
  write("drawable/ic_launcher_foreground.xml", FOREGROUND),
  // O template do Capacitor traz drawable-v24/ic_launcher_foreground.xml
  // com o robô padrão do Android, e recurso com qualificador v24 vence
  // o drawable/ puro em qualquer aparelho atual: sem sobrescrever
  // aqui, o ícone sai fundo vermelho com o robô branco do template.
  write("drawable-v24/ic_launcher_foreground.xml", FOREGROUND),
  write("mipmap-anydpi-v26/ic_launcher.xml", ADAPTIVE),
  write("mipmap-anydpi-v26/ic_launcher_round.xml", ADAPTIVE),
  write("values/ic_launcher_background.xml", BACKGROUND),
];

// PNG legados: o template do Capacitor traz o ícone genérico nas
// pastas mipmap-*, e é ele que aparece onde o adaptive não é
// usado (aparelhos antigos e algumas notificações). Sobrescreve
// todos com o ícone oficial (src-tauri/icons/icon.png); o Android
// escala para cada densidade.
const officialIcon = path.join(root, "src-tauri", "icons", "icon.png");
if (fs.existsSync(officialIcon)) {
  for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
    for (const name of ["ic_launcher.png", "ic_launcher_round.png",
                        "ic_launcher_foreground.png"]) {
      const file = path.join(res, `mipmap-${density}`, name);
      if (fs.existsSync(path.dirname(file))) {
        fs.copyFileSync(officialIcon, file);
        written.push(file);
      }
    }
  }
}
console.log(
  `android-icon-hook: adaptive icon do Muux gerado (${written.length} arquivos)`);
