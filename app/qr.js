// QR code gerado no próprio aparelho (sem serviço externo de
// imagem): modo byte, correção de erro M, versões 1–6 — o bastante
// para o código da sala do Ouvir junto. Devolve a matriz de
// módulos e um SVG pronto para a tela.

// [total de codewords, codewords de correção por bloco, nº de blocos]
const VERSIONS_M = [
  null,
  [26, 10, 1], [44, 16, 1], [70, 26, 1],
  [100, 18, 2], [134, 24, 2], [172, 16, 4],
];
const ALIGNMENT = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];
const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 7];

// ---------- Reed-Solomon sobre GF(256), polinômio 0x11d ----------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x; LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= gfMul(poly[j], EXP[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly.reverse(); // maior grau primeiro
}

function rsRemainder(data, degree) {
  const gen = rsGenerator(degree);
  const result = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < degree; i += 1) {
      result[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return result;
}

// ---------- Codificação ----------
function dataCodewords(bytes, version) {
  const [total, ecPerBlock, blocks] = VERSIONS_M[version];
  const dataTotal = total - ecPerBlock * blocks;
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  push(0b0100, 4); // modo byte
  push(bytes.length, 8);
  for (const byte of bytes) push(byte, 8);
  const capacity = dataTotal * 8;
  push(0, Math.min(4, capacity - bits.length)); // terminador
  while (bits.length % 8) bits.push(0);
  const pads = [0xec, 0x11];
  for (let i = 0; bits.length < capacity; i += 1) push(pads[i % 2], 8);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  }
  return codewords;
}

function interleaved(bytes, version) {
  const [total, ecPerBlock, blocks] = VERSIONS_M[version];
  const data = dataCodewords(bytes, version);
  const shortLen = Math.floor(data.length / blocks);
  const longBlocks = data.length % blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let b = 0; b < blocks; b += 1) {
    const len = shortLen + (b >= blocks - longBlocks ? 1 : 0);
    const block = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
  }
  const out = [];
  const maxLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxLen; i += 1) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  void total;
  return out;
}

// ---------- Matriz ----------
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  let version = 0;
  for (let v = 1; v <= 6; v += 1) {
    const [total, ec, blocks] = VERSIONS_M[v];
    if (bytes.length <= total - ec * blocks - 2) { version = v; break; }
  }
  if (!version) throw new Error("texto longo demais para o QR");
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  const set = (x, y, value) => {
    if (x >= 0 && x < size && y >= 0 && y < size) modules[y][x] = value;
  };

  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);

  for (let i = 0; i < size; i += 1) {
    if (modules[6][i] === null) modules[6][i] = i % 2 === 0;
    if (modules[i][6] === null) modules[i][6] = i % 2 === 0;
  }
  for (const cy of ALIGNMENT[version]) {
    for (const cx of ALIGNMENT[version]) {
      if (modules[cy][cx] !== null) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }
  // Reserva das informações de formato + módulo escuro.
  for (let i = 0; i < 9; i += 1) {
    if (modules[8][i] === null) modules[8][i] = false;
    if (modules[i][8] === null) modules[i][8] = false;
  }
  for (let i = 0; i < 8; i += 1) {
    if (modules[8][size - 1 - i] === null) modules[8][size - 1 - i] = false;
    if (modules[size - 1 - i][8] === null) modules[size - 1 - i][8] = false;
  }
  modules[size - 8][8] = true;

  // Dados em zigue-zague, da direita para a esquerda, máscara 0.
  const codewords = interleaved(bytes, version);
  const bits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((cw >> i) & 1);
  }
  for (let i = 0; i < REMAINDER_BITS[version]; i += 1) bits.push(0);
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (modules[y][x] === null && bitIndex < bits.length) {
          let bit = bits[bitIndex];
          bitIndex += 1;
          if ((x + y) % 2 === 0) bit ^= 1; // máscara 0
          modules[y][x] = bit === 1;
        }
      }
    }
  }

  // Informações de formato: nível M (00) + máscara 0, BCH(15,5).
  const data5 = 0b00000;
  let rem = data5;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
  }
  const format = ((data5 << 10) | (rem & 0x3ff)) ^ 0x5412;
  const bit = (i) => ((format >> i) & 1) === 1;
  for (let i = 0; i <= 5; i += 1) modules[i][8] = bit(i);
  modules[7][8] = bit(6);
  modules[8][8] = bit(7);
  modules[8][7] = bit(8);
  for (let i = 9; i < 15; i += 1) modules[8][14 - i] = bit(i);
  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i += 1) modules[size - 15 + i][8] = bit(i);
  modules[size - 8][8] = true;

  return modules.map((row) => row.map((cell) => cell === true));
}

export function qrSvg(text, { size = 176, quiet = 4 } = {}) {
  const matrix = qrMatrix(text);
  const n = matrix.length;
  const total = n + quiet * 2;
  let path = "";
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      if (matrix[y][x]) path += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  return `<svg class="listen-qr" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${total} ${total}" role="img" ` +
    `aria-label="QR code da sala">` +
    `<rect width="${total}" height="${total}" fill="#fff"/>` +
    `<path d="${path}" fill="#111"/></svg>`;
}
