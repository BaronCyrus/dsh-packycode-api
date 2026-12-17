/**
 * The settings panel's stylesheet, built only from DSH design tokens so it
 * follows the host theme (light and dark) and matches the host's own settings
 * pages: settings cards, hairline-divided rows, 0.5px tags, layer-1 inputs.
 * Fallbacks cover hosts that predate the settings-card tokens.
 *
 * @module dsh-packycode-api/client-style
 */

export const STYLE = `
.pkc{display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px}
.pkc-intro{margin:0;color:var(--dsw-alias-label-tertiary)}
.pkc-card{display:flex;flex-direction:column;gap:14px;padding:16px 18px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4,rgba(127,127,127,.3)));border-radius:var(--dsw-radius-xl,20px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2))}
.pkc-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:28px}
.pkc-title{display:flex;align-items:center;gap:8px;margin:0;font-size:15px;font-weight:600;line-height:22px}
.pkc-note{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pkc-link{color:var(--dsw-alias-link,#3964fe);font-weight:500;text-decoration:none;word-break:break-all}
.pkc-link:hover,.pkc-link:focus{outline:none;text-decoration:underline dotted var(--dsw-alias-link,#3964fe);text-underline-offset:3px}
.pkc-warn{margin:0;color:var(--dsw-alias-state-warn-label,#dd8629);font-size:12px;line-height:18px}
.pkc-error{margin:0;color:var(--dsw-alias-state-error-primary,#ec1313);font-size:12px;line-height:18px}
.pkc-label{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px}
.pkc-mono{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;word-break:break-all}
.pkc-detail{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-markdown-code-block);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:pre-wrap;word-break:break-all;max-height:160px;overflow:auto}

.pkc-btn{box-sizing:border-box;display:inline-flex;flex:none;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.pkc-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pkc-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.pkc-btn:disabled{opacity:.4;cursor:not-allowed}
.pkc-btn[data-size=md]{height:32px;padding:0 14px;border-radius:var(--dsw-radius-md,12px);font-size:13px}
.pkc-btn[data-variant=primary]{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.pkc-btn[data-variant=primary]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.pkc-btn[data-variant=ghost]{border-color:transparent;color:var(--dsw-alias-label-secondary)}
.pkc-btn[data-variant=danger]{border-color:transparent;color:var(--dsw-alias-state-error-primary)}
.pkc-btn[data-variant=danger]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}

.pkc-input{box-sizing:border-box;flex:1 1 200px;min-width:0;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.pkc-input:focus{border-color:var(--dsw-alias-state-business-primary)}
.pkc-input::placeholder{color:var(--dsw-alias-label-caption)}
.pkc-input:disabled{opacity:.5}
.pkc-diag-session{flex:1 1 260px;max-width:480px;cursor:pointer}
.pkc-diag-text{width:100%;height:auto;min-height:220px;padding:8px 10px;line-height:18px;resize:vertical;white-space:pre;overflow:auto}
.pkc-community-qr{display:block;align-self:flex-start;width:320px;max-width:100%;height:auto;border-radius:var(--dsw-radius-md,12px)}
.pkc-image-choice{flex:none;width:100%;max-width:300px;cursor:pointer}
.pkc-image-shortcut{display:inline-flex;align-items:center;gap:8px}
.pkc-quota{position:relative;display:inline-flex;align-items:center}
.pkc-quota-value{cursor:help;border-radius:var(--dsw-radius-xs,4px)}
.pkc-quota-value:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.pkc-quota-tooltip{position:absolute;bottom:calc(100% + 8px);left:0;z-index:100;box-sizing:border-box;width:max-content;max-width:min(320px,calc(100vw - 32px));padding:10px 12px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv1);font-size:12px;line-height:20px;white-space:pre-line;overflow-wrap:anywhere;visibility:hidden;opacity:0;pointer-events:none}
.pkc-quota[data-align=end]>.pkc-quota-tooltip{left:auto;right:0}
.pkc-quota:hover>.pkc-quota-tooltip,.pkc-quota:focus-within>.pkc-quota-tooltip{visibility:visible;opacity:1}
.pkc-image-result,.pkc-image-chat{display:flex;flex-direction:column;gap:10px;padding:8px 0}
.pkc-terminal-review{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:8px 12px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.pkc-task-list{padding:6px 0;color:var(--dsw-alias-label-secondary);font-size:13px}
.pkc-task-list summary{width:fit-content;cursor:pointer}
.pkc-task-list ul{margin:6px 0;padding-inline-start:22px;overflow-wrap:anywhere}
.pkc-mirror{min-width:0;font-size:13px}
.pkc-codex-path summary{cursor:pointer;font-size:13px}
.pkc-codex-path[open] summary,.pkc-codex-path .pkc-note{margin-bottom:8px}
.pkc-codex-event{display:grid;gap:5px;min-width:0;padding-block:6px}
.pkc-codex-event .pkc-chip{white-space:normal;overflow-wrap:anywhere}
.pkc-mirror-body .pkc-patch{min-width:0;display:grid;gap:6px}
.pkc-mirror-body .pkc-patch .pkc-mono{flex:1;min-width:0}
.pkc-mirror-toggle{display:flex;align-items:baseline;gap:8px;max-width:100%;padding:3px 0;border:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}
.pkc-mirror-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pkc-mirror-toggle .pkc-meta{flex:none}
.pkc-mirror-body{display:grid;gap:6px;min-width:0;padding:6px 0 6px 16px}
.pkc-mirror-body pre{max-height:26em;overflow:auto;margin:0;font:12px/1.5 var(--ds-font-family-mono,monospace);white-space:pre}
.pkc-patch-range{color:var(--dsw-alias-label-tertiary)}
.pkc-patch [data-change="+"]{background:rgba(35,160,90,.17)}
.pkc-patch [data-change="-"]{background:rgba(210,75,75,.16)}
.pkc-generated-image{display:grid;place-items:center;align-self:flex-start;max-width:100%;width:320px;min-height:80px;padding:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);cursor:zoom-in}
.pkc-generated-image img{display:block;max-width:100%;max-height:480px;object-fit:contain}
.pkc-image-backdrop{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;padding:20px;background:rgba(0,0,0,.84);box-sizing:border-box}
.pkc-image-viewer{display:flex;flex-direction:column;box-sizing:border-box;width:100%;height:100%;min-height:0;color:#f5f5f5;font:13px/1.5 var(--ds-font-family,system-ui,sans-serif)}
.pkc-image-viewer-toolbar{display:flex;align-items:center;gap:8px;flex:0 0 auto;min-height:40px;margin-bottom:12px}
.pkc-image-viewer-name{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(255,255,255,.75)}
.pkc-image-viewer-button{display:inline-flex;align-items:center;justify-content:center;gap:7px;box-sizing:border-box;flex:none;height:36px;padding:0 12px;border:1px solid rgba(255,255,255,.18);border-radius:10px;background:rgba(255,255,255,.08);color:#f5f5f5;font:inherit;cursor:pointer;white-space:nowrap}
.pkc-image-viewer-button:hover:not(:disabled){background:rgba(255,255,255,.18)}
.pkc-image-viewer-button:focus-visible{outline:2px solid #a7c3ff;outline-offset:2px}
.pkc-image-viewer-button:disabled{opacity:.55;cursor:wait}
.pkc-image-viewer-close{width:36px;padding:0;border-color:transparent;background:transparent}
.pkc-image-viewer-canvas{display:flex;align-items:center;justify-content:center;flex:1;min-height:0;overflow:hidden}
.pkc-image-viewer-canvas img{display:block;flex:none;width:auto;height:auto;max-width:100%;max-height:100%;min-width:0;min-height:0;object-fit:contain}
.pkc-image-viewer-error{align-self:center;flex:none;margin:12px 0 0;padding:8px 12px;border-radius:8px;background:#4d2222;color:#ffd3d3;text-align:center}
.pkc-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px}

.pkc-chip{flex:none;padding:0 8px;border-radius:999px;font-size:11px;font-weight:500;line-height:18px;white-space:nowrap}
.pkc-chip[data-tone=success]{background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary)}
.pkc-chip[data-tone=danger]{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.pkc-chip[data-tone=info]{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.pkc-chip[data-tone=neutral]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.pkc-tag{flex:none;padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs,4px);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;line-height:18px;cursor:default}
.pkc-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.pkc-dot[data-tone=success]{background:var(--dsw-alias-state-success-primary)}
.pkc-dot[data-tone=warn]{background:var(--dsw-alias-state-warn-primary)}
.pkc-dot[data-tone=danger]{background:var(--dsw-alias-state-error-primary)}


.pkc-list{display:flex;flex-direction:column}
.pkc-row{display:flex;flex-direction:column;gap:8px;padding:12px 0;border-top:.5px solid var(--dsw-alias-border-l2)}
.pkc-row:first-child{border-top:0;padding-top:2px}
.pkc-row-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}
.pkc-row-name{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;font-weight:500}
.pkc-row-name>.pkc-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pkc-actions{display:flex;flex-wrap:wrap;gap:4px}
.pkc-meta{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.pkc-figures{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pkc-figures b{margin-left:4px;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}
.pkc-bar{height:4px;overflow:hidden;border-radius:999px;background:var(--dsw-alias-interactive-bg-active)}
.pkc-bar>span{display:block;height:100%;border-radius:inherit;background:var(--dsw-alias-state-success-primary)}
.pkc-bar[data-level=warn]>span{background:var(--dsw-alias-state-warn-primary)}
.pkc-bar[data-level=low]>span{background:var(--dsw-alias-state-error-primary)}
.pkc-groups{display:flex;flex-wrap:wrap;align-items:center;gap:6px 6px}
.pkc-groups>.pkc-label{margin-right:2px}
.pkc-reach{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:12px;line-height:18px}
.pkc-reach>span{display:inline-flex;align-items:center;gap:4px;cursor:default}
.pkc-reach>span[data-state=ok]{color:var(--dsw-alias-state-success-primary)}
.pkc-reach>span[data-state=partial]{color:var(--dsw-alias-state-warn-label,#dd8629)}
.pkc-reach>span[data-state=no]{color:var(--dsw-alias-label-caption);text-decoration:line-through}
.pkc-add{display:flex;flex-direction:column;gap:8px;padding-top:14px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pkc-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:14px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pkc-toggle-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.pkc-switch{box-sizing:border-box;position:relative;display:inline-flex;flex:0 0 auto;align-items:center;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3,var(--dsw-alias-interactive-bg-active));cursor:pointer;transition:background-color .15s}
.pkc-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#3964fe))}
.pkc-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#3964fe));outline-offset:2px}
.pkc-switch:disabled{opacity:.5;cursor:default}
.pkc-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground,#fff);transition:transform .12s ease}
.pkc-switch[aria-checked=false]>.pkc-switch-thumb{background:var(--dsw-alias-switch-thumb,#fff)}
.pkc-switch[aria-checked=true]>.pkc-switch-thumb{transform:translateX(16px)}

.pkc-models{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:0;padding:0;min-width:0;border:0}
.pkc-model{display:flex;align-items:center;gap:10px;min-width:0;padding:10px 12px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-interactive-bg-hover);cursor:pointer}
.pkc-model>input{flex:none;width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-state-business-primary)}
.pkc-model>span{display:flex;flex-direction:column;min-width:0;gap:2px}
.pkc-model b{font-size:13px;font-weight:500}
.pkc-models:disabled .pkc-model{opacity:.5;cursor:not-allowed}

.pkc-setting{display:grid;grid-template-columns:112px minmax(0,1fr);gap:6px 16px;align-items:start}
.pkc-setting>.pkc-label{padding-top:5px}
.pkc-setting>div{display:flex;flex-direction:column;gap:6px;min-width:0}
.pkc-seg{display:inline-flex;flex-wrap:wrap;align-self:flex-start;gap:2px;max-width:100%;padding:2px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-interactive-bg-hover)}
.pkc-seg>button{height:28px;padding:0 12px;border:0;border-radius:calc(var(--dsw-radius-md,12px) - 2px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.pkc-seg>button:hover:not(:disabled):not([aria-checked=true]){color:var(--dsw-alias-label-primary)}
.pkc-seg>button[aria-checked=true]{background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:var(--dsw-shadow-lv1)}
.pkc-seg>button:disabled{cursor:not-allowed;opacity:.5}
.pkc-status{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;font-size:13px}
.pkc-status>b{font-weight:600;font-variant-numeric:tabular-nums}
.pkc-callout{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-state-warn-tertiary)}
.pkc-callout[data-tone=info]{background:var(--dsw-alias-state-business-tertiary)}
.pkc-callout>.pkc-title{font-size:13px}
.pkc-split{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}

.pkc-advanced>summary{width:fit-content;padding:2px 4px;margin-left:-4px;border-radius:var(--dsw-radius-sm,8px);color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px;cursor:pointer}
.pkc-advanced>summary:hover{background:var(--dsw-alias-interactive-bg-hover)}
.pkc-advanced[open]>summary{margin-bottom:10px}
.pkc-field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px}
.pkc-advanced-card>summary{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;min-height:28px;cursor:pointer;user-select:none;list-style:none}
.pkc-advanced-card>summary::-webkit-details-marker{display:none}
.pkc-advanced-card>summary::marker{content:""}
.pkc-advanced-card>summary>.pkc-title::before{content:"▸";font-size:12px;color:var(--dsw-alias-label-tertiary)}
.pkc-advanced-card[open]>summary>.pkc-title::before{content:"▾"}
.pkc-advanced-body,.pkc-advanced-form{display:flex;flex-direction:column;gap:14px}
.pkc-advanced-body{padding-top:14px}
.pkc-number{flex:none;width:160px}

.pkc-composer{display:inline-flex;flex:0 0 auto;align-items:center;box-sizing:border-box;height:28px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:20px;font-variant-numeric:tabular-nums;white-space:nowrap;user-select:none}
.pkc-menu-option{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:34px;padding:0 8px;border-radius:var(--dsw-radius-md,12px);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.pkc-menu-option-label{display:inline-flex;align-items:center;gap:4px;min-width:0}
.pkc-menu-choice{box-sizing:border-box;width:100%;gap:6px;border:0;background:transparent;font-family:inherit;font-weight:400;cursor:pointer}
.pkc-menu-choice:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
.pkc-menu-choice:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
@media (hover:hover){.pkc-menu-choice:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.pkc-menu-value{margin-left:auto}
.pkc-menu-value,.pkc-menu-value+svg{color:var(--dsw-alias-label-tertiary)}
.pkc-menu-choice[aria-expanded=true] svg{transform:rotate(90deg)}
.pkc-menu-note{padding:4px 8px 6px}
.pkc-menu-info{position:relative;z-index:1;display:inline-flex;flex:none;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-caption);cursor:pointer}
.pkc-menu-info:hover,.pkc-menu-info:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);outline:none}
.pkc-menu-option .pkc-menu-toggle{position:static}
.pkc-menu-toggle::after{content:"";position:absolute;inset:0;border-radius:var(--dsw-radius-md,12px)}
.pkc-menu-option:has(.pkc-menu-toggle:focus-visible){background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.pkc-menu-option:has(.pkc-menu-toggle:not(:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover)}}
.pkc-menu-tooltip{position:fixed;z-index:1200;box-sizing:border-box;width:max-content;max-width:min(300px,calc(100vw - 24px));padding:6px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-tooltip-bg,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-tooltip-label,var(--dsw-alias-label-primary));box-shadow:var(--dsw-shadow-lv1);font-size:12px;line-height:18px;white-space:pre-line;overflow-wrap:break-word;pointer-events:none}
.pkc-menu-error{padding:2px 8px 4px}

@media (max-width:640px){
  .pkc-setting{grid-template-columns:1fr}
  .pkc-models{grid-template-columns:1fr}
  .pkc-setting>.pkc-label{padding-top:0}
}
`
