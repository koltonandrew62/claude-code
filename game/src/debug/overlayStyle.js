// Stylesheet for the debug overlay, injected once on first show (index.html is
// integrator-owned, so the overlay carries its own CSS). Studio palette, sharp
// corners, hairlines, monospace: a tool, not a HUD.
export const DEBUG_CSS = `
#bm-debug{position:fixed;top:8px;right:8px;bottom:8px;width:372px;z-index:9000;display:flex;flex-direction:column;
  background:rgba(11,13,16,.9);color:#e8e2d0;border:1px solid rgba(232,226,208,.14);
  font:11px/1.38 ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
  font-variant-numeric:tabular-nums;pointer-events:auto;box-shadow:0 4px 24px rgba(0,0,0,.5);
  user-select:text;-webkit-user-select:text;cursor:default}
#bm-debug *{box-sizing:border-box}
#bm-debug .bmd-head{display:flex;align-items:baseline;gap:10px;padding:7px 10px 6px;border-bottom:1px solid rgba(232,226,208,.12)}
#bm-debug .bmd-title{font-size:10px;letter-spacing:.16em;color:#8d8a80}
#bm-debug .bmd-mode{font-size:10px;letter-spacing:.08em;color:#d4a24c;text-transform:uppercase}
#bm-debug .bmd-fps{margin-left:auto;font-size:16px;line-height:1}
#bm-debug .bmd-fps small{font-size:10px;color:#8d8a80;margin-left:3px}
#bm-debug .bmd-hint{padding:3px 10px;font-size:10px;color:#8d8a80;border-bottom:1px solid rgba(232,226,208,.08)}
#bm-debug .bmd-body{flex:1;overflow-y:auto;padding:0 10px 8px;scrollbar-width:thin;scrollbar-color:rgba(232,226,208,.2) transparent}
#bm-debug .bmd-sec{border-top:1px solid rgba(232,226,208,.08);padding:6px 0 7px}
#bm-debug .bmd-sec:first-child{border-top:0}
#bm-debug .bmd-sec>h4{margin:0 0 4px;font:inherit;font-size:10px;letter-spacing:.14em;color:#8d8a80;cursor:pointer;
  display:flex;justify-content:space-between;user-select:none}
#bm-debug .bmd-sec>h4:hover{color:#e8e2d0}
#bm-debug .bmd-sec>h4 i{font-style:normal;letter-spacing:0}
#bm-debug .bmd-sec.collapsed>:not(h4){display:none}
#bm-debug .bmd-kv{display:grid;grid-template-columns:70px 1fr;column-gap:8px}
#bm-debug .bmd-kv>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bm-debug .bmd-kv>span:nth-child(odd){color:#8d8a80}
#bm-debug .bmd-line{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bm-debug .dim{color:#8d8a80}
#bm-debug .warn{color:#d4a24c}
#bm-debug .bad{color:#c8452f}
#bm-debug .ok{color:#7fb7d9}
#bm-debug canvas{display:block;width:100%;margin:4px 0 3px;background:rgba(0,0,0,.28);border:1px solid rgba(232,226,208,.06)}
#bm-debug .bmd-row{display:flex;gap:4px;align-items:center;margin-top:4px}
#bm-debug .bmd-row>.grow{flex:1;min-width:0}
#bm-debug .bmd-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
#bm-debug button{font:inherit;color:#e8e2d0;background:rgba(232,226,208,.045);border:1px solid rgba(232,226,208,.15);
  border-radius:1px;padding:4px 7px;cursor:pointer;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  transition:background-color .12s ease-out,color .12s ease-out,border-color .12s ease-out}
#bm-debug button:hover:not(:disabled){background:rgba(232,226,208,.1);color:#fff}
#bm-debug button:active:not(:disabled){background:rgba(212,162,76,.18)}
#bm-debug button.on{border-color:rgba(212,162,76,.8);color:#d4a24c;box-shadow:inset 2px 0 0 #d4a24c}
#bm-debug button:disabled{opacity:.35;cursor:default}
#bm-debug input,#bm-debug select,#bm-debug textarea{font:inherit;color:#e8e2d0;background:rgba(0,0,0,.35);
  border:1px solid rgba(232,226,208,.15);border-radius:1px;padding:3px 6px;outline:none}
#bm-debug input:focus,#bm-debug select:focus,#bm-debug textarea:focus{border-color:rgba(212,162,76,.7)}
#bm-debug input[type=checkbox]{margin:0 3px 0 0;accent-color:#d4a24c;vertical-align:-2px}
#bm-debug label{color:#8d8a80;white-space:nowrap}
#bm-debug select{max-width:100%}
#bm-debug .bmd-ev{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bm-debug .bmd-ev b{font-weight:400;color:#e8e2d0}
#bm-debug .bmd-ev.c-enemy b{color:#c8452f}
#bm-debug .bmd-ev.c-player b{color:#7fb7d9}
#bm-debug .bmd-ev.c-mission b{color:#d4a24c}
#bm-debug .bmd-events{min-height:40px;margin-top:4px}
#bm-debug .bmd-status{margin-top:4px;color:#8d8a80;min-height:1.38em;white-space:pre-wrap;word-break:break-all}
#bm-debug textarea{width:100%;height:120px;margin-top:4px;resize:vertical;font-size:10px;white-space:pre;color:#cfc9b8}
`;
