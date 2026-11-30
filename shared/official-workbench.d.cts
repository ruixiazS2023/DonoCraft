export type BuiltinDocument = 'script'|'storyboard'|'shot'|'assets'|'media'|'image-generator'|'delivery';
export type WorkbenchIcon = 'file'|'film'|'clapperboard'|'image'|'download'|'workflow';
export type OfficialWorkbench = {api:1;canvas:{title:string;icon:WorkbenchIcon};id:string;mode:'default'|'recovery';mainView:'dono'|'recovery';navigation:{id:'canvas'|'preview'|'script';title:string;icon:WorkbenchIcon}[];documents:{id:BuiltinDocument;title:string;menuTitle?:string;icon:WorkbenchIcon}[];message?:string};
export const DEFAULT_WORKBENCH: OfficialWorkbench;
export const RECOVERY_WORKBENCH: OfficialWorkbench;
export function parseWorkbench(value:unknown):OfficialWorkbench;
export function allowRecoveryChannel(channel:string):boolean;
