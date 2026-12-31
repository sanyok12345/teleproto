import type { Socket } from "node:net";
import { Buffer } from "../buffer";

export class ProxyPeer {
    constructor(private readonly socket: Socket) {}

    write(data: Uint8Array | string) {
        this.socket.write(data);
    }

    read(length: number): Promise<Buffer> {
        const { socket } = this;
        return new Promise((resolve) => {
            const take = () => {
                const bytes: Buffer | null = socket.read(length);
                if (bytes?.length !== length) return;
                socket.off("readable", take);
                resolve(bytes);
            };
            socket.on("readable", take);
            take();
        });
    }

    async readLine(): Promise<string> {
        let line = "";
        while (!line.endsWith("\n")) line += (await this.read(1)).toString("latin1");
        return line.replace(/\r?\n$/, "");
    }

    assertNothingUnread() {
        if (this.socket.readableLength) throw new Error("The proxy has sent too much data");
    }
}
