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

  constructor(private url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`) {
    this.connect();
  }

  private connect() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setUp(true);
      if (this.greeting) ws.send(JSON.stringify(this.greeting));
    };
    ws.onmessage = (e) => {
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
    this.ws?.close();
  }
}
