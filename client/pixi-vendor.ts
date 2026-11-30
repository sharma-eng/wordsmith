import * as PIXI from 'pixi.js';
// Despite its package name, this installs static shader/uniform synchronizers
// so Pixi works under script-src 'self' without enabling unsafe-eval.
import 'pixi.js/unsafe-eval';
globalThis.PIXI = PIXI;
