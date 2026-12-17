// Reconnecting WebSocket client for /ws. Re-sends the greeting (hello / watch) after every reconnect.
export type Msg = { t: string; [k: string]: any };

export class Live {
  private ws?: WebSocket;
  private retry = 0;
  private closed = false;
  private listeners = new Set<(m: Msg) => void>();
  private statusListeners = new Set<(up: boolean) => void>();
  greeting?: Msg;
  up = false;

  private lastMsg = 0;
  private beat?: ReturnType<typeof setInterval>;
  private pingAt = 0;

  constructor(private url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`) {
    this.connect();
    // Heartbeat: a socket can die without a close event (phone changed network, NAT timeout), and
    // then questions are missed and taps lost. Ping every 20 s; if nothing came back since the last
    // ping, drop the socket so it reconnects. Compared with the ping time, not the clock, so a
    // background tab's slowed timers don't count as silence.
    this.beat = setInterval(() => {
      if (this.closed || this.ws?.readyState !== WebSocket.OPEN) return;
      if (this.pingAt && this.lastMsg < this.pingAt) {
        this.pingAt = 0;
        this.ws.close();
        return;
      }
      this.pingAt = Date.now();
      this.send({ t: "ping" });
    }, 20_000);
  }

  private connect() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.pingAt = 0;
      this.setUp(true);
      if (this.greeting) ws.send(JSON.stringify(this.greeting));
    };
    ws.onmessage = (e) => {
      this.lastMsg = Date.now();
      const m = JSON.parse(e.data) as Msg;
      for (const l of this.listeners) l(m);
    };
    ws.onclose = () => {
      this.setUp(false);
      if (this.closed) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  private setUp(up: boolean) {
    this.up = up;
    for (const l of this.statusListeners) l(up);
  }

  send(m: Msg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  /** Set the message sent on every (re)connect, and send it now. */
  greet(m: Msg) {
    this.greeting = m;
    this.send(m);
  }

  on(l: (m: Msg) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onStatus(l: (up: boolean) => void) {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  close() {
    this.closed = true;
    clearInterval(this.beat);
    this.ws?.close();
  }
}
