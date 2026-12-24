// Vercel runs this for /api/… and for the vehicle list (see vercel.json). Everything else is a plain file.
import { cloudHandler } from '../server/cloud.js';

export default cloudHandler(process.env);
