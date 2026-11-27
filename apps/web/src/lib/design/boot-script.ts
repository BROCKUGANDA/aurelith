import { ACCENT_IDS, MOTION_PREFERENCES, THEME_IDS } from "./themes";

/**
 * Pre-paint theme bootstrap.
 *
 * Runs before React hydrates so the document never paints the default palette
 * for a user who selected another one. It only reads the same localStorage key
 * the Zustand store persists to, validates every value against the allowlists,
 * and writes attributes. Any failure leaves the server-rendered defaults, which
 * are always valid.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{
var key="aurelith.theme.v1";
var raw=window.localStorage.getItem(key);
var parsed=raw?JSON.parse(raw):null;
var state=(parsed&&parsed.state)||{};
var themes=${JSON.stringify(THEME_IDS)};
var accents=${JSON.stringify(ACCENT_IDS)};
var motions=${JSON.stringify(MOTION_PREFERENCES)};
var root=document.documentElement;
if(themes.indexOf(state.theme)!==-1){root.setAttribute("data-theme",state.theme);}
if(accents.indexOf(state.accent)!==-1){root.setAttribute("data-accent-choice",state.accent);root.setAttribute("data-accent",state.accent);}else{root.removeAttribute("data-accent-choice");root.removeAttribute("data-accent");}
var motion=motions.indexOf(state.motion)!==-1?state.motion:"system";
if(motion==="reduced"||motion==="full"){root.setAttribute("data-motion",motion);}
else{root.setAttribute("data-motion",window.matchMedia("(prefers-reduced-motion: reduce)").matches?"reduced":"full");}
document.addEventListener("keydown",function(event){if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="k"){var trigger=document.querySelector("[data-command-palette-trigger]");if(trigger){event.preventDefault();trigger.click();}}},true);
}catch(e){}})();`;
