import { castError } from "../errors/castError";
import { unionId } from "../Helpers";
import { Api } from "../tl/api";
import { getAttributes } from "./fileTypes";
import { getInputDocument, getInputPhoto } from "./inputFiles";

/** Similar to {@link getInputPeer}, but for geo points. */
export function getInputGeo(geo: any): Api.TypeInputGeoPoint {
    if (geo === undefined) throw castError(geo, "InputGeoPoint");
    if (geo.SUBCLASS_OF_ID === unionId("InputGeoPoint")) return geo;
    if (geo instanceof Api.GeoPoint) return new Api.InputGeoPoint({ lat: geo.lat, long: geo.long });
    if (geo instanceof Api.GeoPointEmpty) return new Api.InputGeoPointEmpty();
    if (geo instanceof Api.MessageMediaGeo) return getInputGeo(geo.geo);
    if (geo instanceof Api.Message) return getInputGeo(geo.media);
    throw castError(geo, "InputGeoPoint");
}

export interface GetInputMediaInterface {
    isPhoto?: boolean;
    attributes?: Api.TypeDocumentAttribute[];
    forceDocument?: boolean;
    voiceNote?: boolean;
    videoNote?: boolean;
    supportsStreaming?: boolean;
    spoiler?: boolean;
    ttlSeconds?: number;
    videoCover?: Api.TypeInputPhoto;
    videoTimestamp?: number;
    nosoundVideo?: boolean;
}

/**
 * Similar to {@link getInputPeer}, but for media.
 *
 * An uploaded file ({@link Api.InputFile}) becomes a photo if `isPhoto` is set. Otherwise it becomes a document,
 * and the other parameters say how to treat it.
 *
 * @param media - the media to convert
 * @param params - how to treat an uploaded file
 * @param params.isPhoto - whether it's a photo or not
 */
export function getInputMedia(
    media: any,
    {
        isPhoto = false,
        attributes,
        forceDocument = false,
        voiceNote = false,
        videoNote = false,
        supportsStreaming = false,
        spoiler,
        ttlSeconds,
        videoCover,
        videoTimestamp,
        nosoundVideo,
    }: GetInputMediaInterface = {}
): Api.TypeInputMedia {
    const isOfType = (type: string) => media.SUBCLASS_OF_ID === unionId(type);
    if (isOfType("InputMedia")) return media;
    if (isOfType("InputPhoto") || media instanceof Api.Photo || media instanceof Api.photos.Photo || media instanceof Api.PhotoEmpty) {
        return new Api.InputMediaPhoto({ id: getInputPhoto(media), spoiler, ttlSeconds });
    }
    if (isOfType("InputDocument") || media instanceof Api.Document || media instanceof Api.DocumentEmpty) {
        return new Api.InputMediaDocument({ id: getInputDocument(media), spoiler, ttlSeconds, videoCover, videoTimestamp });
    }
    if (media instanceof Api.MessageMediaPhoto) {
        return new Api.InputMediaPhoto({ id: getInputPhoto(media.photo), spoiler, ttlSeconds: ttlSeconds ?? media.ttlSeconds });
    }
    if (media instanceof Api.MessageMediaDocument) {
        return new Api.InputMediaDocument({
            id: getInputDocument(media.document),
            spoiler,
            ttlSeconds: ttlSeconds ?? media.ttlSeconds,
            videoCover,
            videoTimestamp,
        });
    }
    if (media instanceof Api.InputFile || media instanceof Api.InputFileBig) {
        if (isPhoto) return new Api.InputMediaUploadedPhoto({ file: media, spoiler, ttlSeconds });
        const { attrs, mimeType } = getAttributes(media, { attributes, forceDocument, voiceNote, videoNote, supportsStreaming });
        return new Api.InputMediaUploadedDocument({
            file: media,
            mimeType,
            attributes: attrs,
            forceFile: forceDocument,
            spoiler,
            ttlSeconds,
            videoCover,
            videoTimestamp,
            nosoundVideo,
        });
    }
    if (media instanceof Api.Message) return getInputMedia(media.media, { isPhoto });
    return inputMediaWithoutFile(media);
}

function inputMediaWithoutFile(media: unknown): Api.TypeInputMedia {
    if (media instanceof Api.MessageMediaGame) {
        return new Api.InputMediaGame({ id: new Api.InputGameID({ id: media.game.id, accessHash: media.game.accessHash }) });
    }
    if (media instanceof Api.MessageMediaContact) {
        const { phoneNumber, firstName, lastName, vcard } = media;
        return new Api.InputMediaContact({ phoneNumber, firstName, lastName, vcard });
    }
    if (media instanceof Api.MessageMediaGeo) return new Api.InputMediaGeoPoint({ geoPoint: getInputGeo(media.geo) });
    if (media instanceof Api.MessageMediaVenue) {
        const { geo, title, address, provider, venueId, venueType } = media;
        return new Api.InputMediaVenue({ geoPoint: getInputGeo(geo), title, address, provider, venueId, venueType });
    }
    if (media instanceof Api.MessageMediaDice) return new Api.InputMediaDice({ emoticon: media.emoticon });
    if (media instanceof Api.MessageMediaPoll) return inputPoll(media);
    if (media instanceof Api.Poll) return new Api.InputMediaPoll({ poll: media });
    if (
        media instanceof Api.MessageMediaEmpty ||
        media instanceof Api.MessageMediaUnsupported ||
        media instanceof Api.ChatPhotoEmpty ||
        media instanceof Api.UserProfilePhotoEmpty ||
        media instanceof Api.ChatPhoto ||
        media instanceof Api.UserProfilePhoto
    ) {
        return new Api.InputMediaEmpty();
    }
    throw castError(media, "InputMedia");
}

function inputPoll({ poll, results, attachedMedia }: Api.MessageMediaPoll): Api.InputMediaPoll {
    const correctAnswers = poll.quiz ? correctAnswersOf(poll.answers, results.results) : undefined;
    return new Api.InputMediaPoll({
        poll: new Api.Poll({
            id: poll.id,
            question: poll.question,
            answers: poll.answers.map(inputAnswer),
            closed: poll.closed,
            publicVoters: poll.publicVoters,
            multipleChoice: poll.multipleChoice,
            quiz: poll.quiz,
            openAnswers: poll.openAnswers,
            revotingDisabled: poll.revotingDisabled,
            shuffleAnswers: poll.shuffleAnswers,
            hideResultsUntilClose: poll.hideResultsUntilClose,
            creator: poll.creator,
            subscribersOnly: poll.subscribersOnly,
            countriesIso2: poll.countriesIso2,
            closePeriod: poll.closePeriod,
            closeDate: poll.closeDate,
            hash: poll.hash,
        }),
        correctAnswers,
        solution: results.solution,
        solutionEntities: results.solutionEntities,
        attachedMedia: attachedMedia ? getInputMedia(attachedMedia) : undefined,
        solutionMedia: results.solutionMedia ? getInputMedia(results.solutionMedia) : undefined,
    });
}

function correctAnswersOf(answers: Api.TypePollAnswer[], voters: Api.TypePollAnswerVoters[] | undefined): number[] {
    if (!voters) throw new Error("Cannot cast unanswered quiz to any kind of InputMedia.");
    const isCorrect = (answer: Api.TypePollAnswer) =>
        answer instanceof Api.PollAnswer && voters.some(({ correct, option }) => correct && option.equals(answer.option));
    return answers.flatMap((answer, index) => (isCorrect(answer) ? [index] : []));
}

function inputAnswer(answer: Api.TypePollAnswer): Api.TypePollAnswer {
    if (!(answer instanceof Api.PollAnswer)) return answer;
    const { text, option, media, addedBy, date } = answer;
    const inputMedia = media ? (getInputMedia(media) as unknown as Api.TypeMessageMedia) : undefined;
    return new Api.PollAnswer({ text, option, media: inputMedia, addedBy, date });
}
