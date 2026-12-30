export function reCaptchaChallenge(error: { errorMessage?: string }): [siteKey: string, action: string] | undefined {
    const match = error.errorMessage?.match(/^RECAPTCHA_CHECK_(.*?)_*(6L[-\w]+)/);
    return match ? [match[2], match[1]] : undefined;
}
