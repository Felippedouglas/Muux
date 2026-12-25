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

// Infinito oficial (src-tauri/icons/icon.png) em viewport 512, escalado para o
// canvas adaptive de 108 com zona segura central.
const FOREGROUND = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="512" android:viewportHeight="512">
    <group android:scaleX="0.82" android:scaleY="0.82"
        android:translateX="46" android:translateY="46">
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

// PNG legados ficam (minSdk 24 resolve por eles abaixo da API 26);
// launcher moderno usa o adaptive acima.
console.log(
  `android-icon-hook: adaptive icon do Muux gerado (${written.length} arquivos)`);
