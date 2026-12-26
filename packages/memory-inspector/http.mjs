// The Inspector's page API behind the shared Owner-only HTTP boundary. Memory
// errors can quote private text, so the page only learns the kind of refusal.
export const handler = ({ownerHttp, ...options}) => ownerHttp({
  ...options, path: '/memory-inspector/api', maxBytes: 16384, unavailable: 'Inspector unavailable', code: 'memory',
  failure({message}) {
    const status = /Revision conflict/.test(message) ? 409 : /Unauthorized|read only/.test(message) ? 403 : 400;
    return {status, message: status === 409 ? 'Revision conflict; reload before editing' : 'Request rejected by memory policy'};
  },
});
