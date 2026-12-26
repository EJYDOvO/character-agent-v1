// The character manager's page API behind the shared Owner-only HTTP boundary.
export const MAX_BODY_BYTES = 256 * 1024;
export const API_PATH = '/character-manager/api';
const MAX_MESSAGE_CHARS = 500;

/** @param {{ownerHttp: Function, connection: object, origin: () => string, dispatch: Function, isClosed?: () => boolean}} options */
export const handler = ({ownerHttp, ...options}) => ownerHttp({
  ...options, path: API_PATH, maxBytes: MAX_BODY_BYTES, unavailable: 'Character manager unavailable', code: 'character',
  failure: error => ({status: /Revision conflict/.test(error.message) ? 409 : 400, message: String(error.message).slice(0, MAX_MESSAGE_CHARS)}),
});
