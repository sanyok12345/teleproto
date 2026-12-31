import { TelegramClient, type Api } from "teleproto";
import { NewMessage } from "teleproto/events";
import { StoreSession } from "teleproto/sessions";
import { renderSVG } from "uqr";

const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const setting = (name: string): string => (localStorage[name] ??= prompt(`${name} from my.telegram.org`));

const apiId = Number(setting("api_id"));
const apiHash = setting("api_hash");
const client = new TelegramClient(new StoreSession("web"), apiId, apiHash, {});
await client.connect();

if (!(await client.checkAuthorization())) {
    await client.signInUserWithQrCode({ apiId, apiHash }, {
        qrCode: async ({ url }) => {
            find("qr").innerHTML = renderSVG(url);
        },
        password: async (hint) => prompt(`Cloud password (${hint})`)!,
        onError: console.error,
    });
}
find("qr").remove();

let chat: Api.TypeInputPeer = await client.getInputEntity("me");
let stopListening = () => {};

async function show(message: Api.Message) {
    const line = document.createElement("p");
    line.textContent = message.text;
    find("messages").append(line);
    if (!message.photo) return;
    const image = new Image();
    image.src = URL.createObjectURL(new Blob([(await message.downloadMedia()) as BlobPart]));
    line.append(image);
}

async function open(peer: Api.TypeInputPeer) {
    chat = peer;
    stopListening();
    stopListening = client.updates.on(new NewMessage({ incoming: true, chats: [chat] }), (event) => show(event.message));
    const history = await client.getMessages(chat, { limit: 30 });
    find("messages").replaceChildren();
    history.reverse().forEach(show);
}

for (const dialog of await client.getDialogs({ limit: 30 })) {
    const button = document.createElement("button");
    button.textContent = dialog.title!;
    button.onclick = () => open(dialog.inputEntity);
    find("chats").append(button);
}

find<HTMLFormElement>("compose").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const { text, file } = Object.fromEntries(new FormData(form)) as { text: string; file: File };
    form.reset();
    show(file.size ? await client.sendFile(chat, { file, caption: text }) : await client.sendMessage(chat, { message: text }));
};
