import { afterEach, expect, test, vi } from "vitest";
import { WebSocketSocket, WebSocketTransport } from "../../../teleproto/network";
import { SocketClosedError } from "../../../teleproto/network/transport/socket/ByteStream";
import type { WebSocketLike } from "../../../teleproto/network/transport";

afterEach(() => {
    WebSocketSocket.webSocketImpl = undefined;
    vi.unstubAllGlobals();
});

function dial(port = 443, testServers = false) {
    const carrier = { binaryType: "", send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null } as WebSocketLike;
    const transport = new WebSocketTransport();
    transport.webSocket = vi.fn(() => carrier);
    const route = transport.resolve();
    const socket = new route.socket();
    const connecting = socket.connect(port, "venus.web.telegram.org", testServers);
    const happen = (event: "onopen" | "onmessage" | "onclose" | "onerror", data?: unknown) => carrier[event]?.({ data } as never);
    return { route, transport, carrier, socket, connecting, happen };
}

test("reads take the bytes of a message as they are and end with the connection", async () => {
    const { route, transport, carrier, socket, connecting, happen } = dial(443, true);
    expect(transport.webSocket).toHaveBeenCalledWith("wss://venus.web.telegram.org:443/apiws_test", "binary");
    expect([carrier.binaryType, route.webSocket]).toEqual(["arraybuffer", true]);
    happen("onopen");
    await connecting;
    const message = Uint8Array.of(1, 2, 3, 4);
    const before = performance.now();
    happen("onmessage", message.buffer);
    const data = await socket.readExactly(4);
    expect(data.buffer).toBe(message.buffer);
    expect(socket.bytesAt).toBeGreaterThanOrEqual(before);
    socket.write(data);
    expect(carrier.send).toHaveBeenCalledWith(data);
    const next = socket.readExactly(1);
    expect(socket.isClosed).toBe(false);
    happen("onclose");
    await expect(next).rejects.toBeInstanceOf(SocketClosedError);
    expect(socket.isClosed).toBe(true);
    expect(() => socket.write(data)).toThrow(SocketClosedError);
    await socket.close();
});

test("a message of text counts as its bytes", async () => {
    const { socket, connecting, happen } = dial();
    happen("onopen");
    await connecting;
    happen("onmessage", "é");
    expect(await socket.readExactly(2)).toEqual(Buffer.from("é"));
});

test("only port 443 is spoken to over TLS", () => {
    const { transport } = dial(80);
    expect(transport.webSocket).toHaveBeenCalledWith("ws://venus.web.telegram.org:80/apiws", "binary");
});

test.each([
    ["onerror", "WebSocket connection to wss://venus.web.telegram.org:443/apiws failed"],
    ["onclose", "WebSocket was closed"],
] as const)("an attempt ends with %s", async (event, message) => {
    const { connecting, happen } = dial();
    happen(event);
    await expect(connecting).rejects.toThrow(message);
});

test("closing a socket closes the WebSocket under it", async () => {
    const { carrier, socket, connecting, happen } = dial();
    happen("onopen");
    await connecting;
    const reading = expect(socket.read(1)).rejects.toThrow("closed");
    await socket.close();
    await reading;
    expect(carrier.close).toHaveBeenCalledOnce();
});

test("the implementation is that of the program, of its class or of the environment", async () => {
    const made: string[] = [];
    const named = (name: string) =>
        class {
            constructor() {
                made.push(name);
            }
        } as never;
    const dialWith = () => void new WebSocketSocket().connect(443, "example.test").catch(() => {});
    vi.stubGlobal("WebSocket", named("environment"));
    dialWith();
    WebSocketSocket.webSocketImpl = named("class");
    dialWith();
    expect(made).toEqual(["environment", "class"]);
    WebSocketSocket.webSocketImpl = undefined;
    vi.stubGlobal("WebSocket", undefined);
    await expect(new WebSocketSocket().connect(443, "example.test")).rejects.toThrow("No WebSocket implementation found");
});
