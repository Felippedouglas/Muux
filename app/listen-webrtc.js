// Ouvir junto pela internet sem servidor: WebRTC (canal de dados
// só para sincronização; o áudio continua local em cada aparelho).
//
// Sinalização mínima sem servidor: troca de códigos de convite.
// 1) Anfitrião gera o código de convite (offer) e manda ao convidado
//    (mensagem, QR...). 2) Convidado cola o código e devolve o
//    código de resposta (answer). 3) Anfitrião cola a resposta.
// Depois disso a conexão é direta entre os aparelhos (STUN público
// só ajuda a descobrir o endereço). Redes com CGNAT/firewall podem
// bloquear o P2P — nesse caso o app oferece o relay configurável,
// sem fingir que conectou.

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

export function encodeSignal(description) {
  const json = JSON.stringify({ type: description.type, sdp: description.sdp });
  return btoa(String.fromCharCode(...new TextEncoder().encode(json)))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function decodeSignal(code) {
  const base64 = String(code || "").trim()
    .replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function waitIceComplete(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (pc.iceGatheringState === "complete") {
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", check);
    setTimeout(resolve, 5000); // segue com o que já coletou
  });
}

// Transporte no mesmo formato do ListenClient, sobre um canal de
// dados (real ou simulado em teste).
export function dataChannelTransport(channel) {
  const queue = [];
  let onMessage = () => {};
  let onClose = () => {};
  channel.addEventListener("open", () => {
    for (const msg of queue.splice(0)) channel.send(JSON.stringify(msg));
  });
  channel.addEventListener("message", (event) => {
    try { onMessage(JSON.parse(event.data)); } catch { /* ignora */ }
  });
  channel.addEventListener("close", () => onClose());
  return {
    direct: true,
    send(msg) {
      if (channel.readyState === "open") channel.send(JSON.stringify(msg));
      else queue.push(msg);
    },
    onMessage(fn) { onMessage = fn; },
    onClose(fn) { onClose = fn; },
    close() { try { channel.close(); } catch { /* já fechado */ } },
  };
}

export class WebRtcHost {
  constructor() {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.channel = this.pc.createDataChannel("muux-listen");
    this.transport = dataChannelTransport(this.channel);
  }

  async inviteCode() {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await waitIceComplete(this.pc);
    return encodeSignal(this.pc.localDescription);
  }

  async acceptAnswer(code) {
    await this.pc.setRemoteDescription(decodeSignal(code));
  }
}

export class WebRtcGuest {
  constructor() {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.transport = null;
    this.channelReady = new Promise((resolve) => {
      this.pc.addEventListener("datachannel", (event) => {
        this.transport = dataChannelTransport(event.channel);
        resolve(this.transport);
      });
    });
  }

  async answerCode(inviteCode) {
    await this.pc.setRemoteDescription(decodeSignal(inviteCode));
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await waitIceComplete(this.pc);
    return encodeSignal(this.pc.localDescription);
  }
}
