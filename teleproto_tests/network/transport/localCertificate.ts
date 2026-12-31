import { X509Certificate, createPrivateKey } from "node:crypto";

const certificate =
    "MIIBdzCCAR2gAwIBAgIUcZKZWY/nQ/J/yd5SvpGHrvrG6VEwCgYIKoZIzj0EAwIwFTETMBEGA1UEAwwKcHJveHkudGVzdDAgFw0yNjEyMzAyMzI1MjlaGA8y" +
    "MTI2MTIwNjIzMjUyOVowFTETMBEGA1UEAwwKcHJveHkudGVzdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABCdisOyTwIS6jmmu843Vn52AEPxQzCg/91vG" +
    "ULaNEvsyptHvAD7dfToNsVcfjKb4+2TpLRTvhWK9w8rCBv6UA4WjSTBHMB0GA1UdDgQWBBRfn9UikEo9f/nU320yaGbknU5a0zAPBgNVHRMBAf8EBTADAQH/" +
    "MBUGA1UdEQQOMAyCCnByb3h5LnRlc3QwCgYIKoZIzj0EAwIDSAAwRQIgGMHiwoYvu8gotVQbIlBmYxrzQDM3eCT6e6fyHXA/uZoCIQCNZAUj6ei/VZ+UpcGs" +
    "RIlQYgCxRhBZN9jAypDfdX+C7g==";
const key =
    "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgYjv/GZug0JjQ2rN1knPOKhYOrU3jistxO2Gqnv9N1gmhRANCAAQnYrDsk8CEuo5prvON1Z+d" +
    "gBD8UMwoP/dbxlC2jRL7MqbR7wA+3X06DbFXH4ym+Ptk6S0U74VivcPKwgb+lAOF";

export const localCertificate = {
    cert: new X509Certificate(Buffer.from(certificate, "base64")).toString(),
    key: createPrivateKey({ key: Buffer.from(key, "base64"), format: "der", type: "pkcs8" }).export({ format: "pem", type: "pkcs8" }),
};
