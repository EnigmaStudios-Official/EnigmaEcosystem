import handlerModule from '../vercel-handler.cjs';

const { createHandler } = handlerModule;

export { createHandler };
export default createHandler();