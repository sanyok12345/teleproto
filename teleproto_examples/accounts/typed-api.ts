import { Api, errors } from "teleproto";
import { startUser } from "../client.ts";

const client = await startUser();

const { fullUser } = await client.api.users.getFullUser({ id: "me" });
console.log("About me:", fullUser.about ?? "nothing");

await client.api.messages.sendMedia({
    peer: "me",
    media: { _: "inputMediaDice", emoticon: "🎲" },
    message: "",
});

const isFree = await client.api.account
    .checkUsername({ username: "durov" })
    .catch(errors.handle({ UsernamePurchaseAvailableError: () => false }));
console.log("Is @durov free:", isFree);

const config = await client.invoke(new Api.help.GetConfig());
console.log("Data center:", config.thisDc);

await client.disconnect();
