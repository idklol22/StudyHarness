/**
 * 01-T169 review fix 3 — paint the saved theme BEFORE the first frame.
 *
 * The static layout is prerendered with factory values. A passive effect is
 * too late (it flashes the factory palette), so the export carries one small
 * blocking inline script. It reads the same versioned snapshot the app uses
 * (the `settings` record plus a precomputed `theme-boot` payload, which also
 * covers imported custom themes) and writes the class, data-* attributes and
 * CSS variables onto <html> before the body paints. The built-in light-theme
 * ids are public core data, not build-machine state.
 */
import { BUILTIN_THEMES } from "../core";

export const THEME_BOOT_SNAPSHOT_KEY = "theme-boot";
export const SETTINGS_SNAPSHOT_KEY = "settings";
export const SNAPSHOT_PREFIX = "lh.snapshot.v1:";

export interface ThemeBootPayload {
	mode: "dark" | "light";
	themeId: string;
	scene: string;
	glass: "on" | "off";
	themeGlass: "1" | "0";
	vars: Record<string, string>;
}

/** Pure: the inline source embedded in the static layout's <head>. */
export function staticThemeBootScript(): string {
	const lightIds = BUILTIN_THEMES.filter((theme) => theme.mode === "light").map((theme) => theme.id);
	const lightList = JSON.stringify(lightIds);
	return `(function(){try{
var d=document.documentElement,p=${JSON.stringify(SNAPSHOT_PREFIX)},b=null,s=null;
try{var raw=localStorage.getItem(p+${JSON.stringify(THEME_BOOT_SNAPSHOT_KEY)});if(raw)b=JSON.parse(raw)}catch(e){}
try{var saved=localStorage.getItem(p+${JSON.stringify(SETTINGS_SNAPSHOT_KEY)});if(saved)s=JSON.parse(saved)}catch(e){}
var v=b&&b.data;
if(v&&v.vars){
for(var k in v.vars){if(Object.prototype.hasOwnProperty.call(v.vars,k))d.style.setProperty(k,v.vars[k])}
d.classList.remove("dark","light");d.classList.add(v.mode);
d.setAttribute("data-theme",v.themeId);d.setAttribute("data-scene",v.scene);
d.setAttribute("data-glass",v.glass);d.setAttribute("data-theme-glass",v.themeGlass);
return;
}
var a=s&&s.data&&s.data.appearance;
if(!a)return;
if(a.theme){d.setAttribute("data-theme",a.theme);if(${lightList}.indexOf(a.theme)>=0){d.classList.remove("dark");d.classList.add("light")}}
if(a.glassPanels===false)d.setAttribute("data-glass","off");
}catch(e){}})();`;
}
