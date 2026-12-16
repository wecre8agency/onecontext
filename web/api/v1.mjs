// /api/v1/* → one function (vercel.json rewrites the sub-path into ?__path=). Logic lives in _lib/app.mjs.
import { createApp } from './_lib/app.mjs';

const handler = createApp();
export default handler;
