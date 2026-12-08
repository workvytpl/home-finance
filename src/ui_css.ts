// Styles for the whole app (docs/UI_REDESIGN_PLAN.md). Sent after the base CSS in views.ts on every page.
// Every rule sits under `.ui2` (the body class); the prefix is kept so these rules still win over the base CSS.
// `.btn.btn` doubles the class on purpose: it must beat the base `main form button:not(.link):not(.ib)` rule without !important.
export const ui2css = `
:root{--navy:#0B2A55;--green:#6BBF59;--canvas:#F6F7F9;--surface:#fff;--text:#1F2937;--text2:#5B6473;--border:#E5E7EB;--ctl:#7A8494;
--pos:#217A35;--pos-bg:#E8F5EA;--danger:#B91C1C;--danger-bg:#FEF2F2;--warn:#925400;--warn-bg:#FFF4E0;--navy-bg:#E6ECF5;--grey-bg:#EEF0F3;
--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:24px;--s6:32px;--r-card:14px;--r-ctl:12px}
.ui2{background:var(--canvas);color:var(--text);line-height:1.45}
.ui2 a:focus-visible,.ui2 button:focus-visible,.ui2 input:focus-visible,.ui2 textarea:focus-visible,.ui2 select:focus-visible,.ui2 summary:focus-visible{outline:2px solid var(--navy);outline-offset:2px}
.ui2 .skip{position:absolute;left:8px;top:-60px;z-index:20;background:var(--navy);color:#fff;padding:10px 14px;border-radius:10px;font-weight:600;text-decoration:none}.ui2 .skip:focus{top:8px}
.ui2 .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ui2 header{border-bottom:2px solid var(--green);padding-top:env(safe-area-inset-top)}
.ui2 .bar{max-width:1120px;margin:0 auto;padding:8px max(16px,env(safe-area-inset-right)) 8px max(16px,env(safe-area-inset-left));gap:8px}
.ui2 .wm{font-size:1.35rem}.ui2 .wm .v{color:var(--navy)}.ui2 .wm .p{color:#4C9A3F}
.ui2 .fam{background:var(--pos-bg);color:var(--navy);font-size:.8125rem;padding:4px 12px}
.ui2 .bell{margin-right:0}.ui2 .bell:hover{background:var(--navy-bg)}
.ui2 .bell b{background:var(--danger)}
.ui2 details.me summary{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%}
.ui2 .av{width:38px;height:38px;border:2px solid var(--green)}
.ui2 .menu{top:48px;padding:8px 12px 12px;width:min(300px,calc(100vw - 24px));max-height:calc(100vh - 140px);max-height:calc(100dvh - 72px);overflow-y:auto;overscroll-behavior:contain;border-radius:var(--r-card)}
.ui2 .menu .who{padding:4px 4px 0}.ui2 .menu .who b{display:block;overflow-wrap:anywhere}
.ui2 .menu .sec{color:var(--text2);font-size:.75rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;margin:12px 4px 2px}
.ui2 .menu a{padding:0 8px;border-radius:10px}.ui2 .menu a:hover,.ui2 .menu .fs:hover{background:var(--grey-bg)}.ui2 .menu a.on{background:var(--navy-bg);color:var(--navy)}
.ui2 .menu .fs{padding:0 8px;border-radius:10px;width:100%}.ui2 .menu .fs small{color:var(--text2)}
.ui2 .menu .btn.btn.out{margin-top:12px;width:100%;text-transform:none;letter-spacing:0}
.ui2 .menu hr{display:none}
.ui2 .tabs{box-shadow:none;border-top:1px solid var(--border);padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.ui2 .tabs a{position:relative;min-height:56px;border-top:0;color:var(--text2);font-size:.7rem;padding:0 2px;min-width:0}
.ui2 .tabs a span{max-width:100%;overflow:hidden;text-overflow:clip;white-space:nowrap}
.ui2 .tabs a.on{background:none;color:var(--navy);font-weight:700}
.ui2 .tabs a.on::before{content:'';position:absolute;top:0;left:50%;width:28px;margin-left:-14px;height:3px;border-radius:0 0 3px 3px;background:var(--green)}
.ui2 .tabs a:hover{background:var(--grey-bg)}
.ui2 main{max-width:1120px;width:100%;padding:8px max(16px,env(safe-area-inset-right)) 24px max(16px,env(safe-area-inset-left))}
.ui2 .col{max-width:760px;margin:0 auto}.ui2 .col.form{max-width:640px}
.ui2 .ph{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;margin:8px 0 16px}
.ui2 h1{font-size:clamp(1.375rem,1.25rem + .5vw,1.5rem);line-height:1.25;font-weight:700;margin:0;flex:1 1 11rem;min-width:0;overflow-wrap:anywhere}
.ui2 h2{font-size:1.0625rem;font-weight:600;margin:24px 0 8px}
.ui2 a.back{display:inline-flex;align-items:center;gap:4px;min-height:44px;margin-left:-4px;padding:0 4px;color:var(--navy);font-weight:600;font-size:.9375rem;text-decoration:none}
.ui2 .btn.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 16px;margin:0;width:auto;border:1px solid var(--navy);border-radius:var(--r-ctl);background:var(--navy);color:#fff;font:inherit;font-size:.9375rem;font-weight:600;text-decoration:none;cursor:pointer;text-align:center}
.ui2 .btn.sec{background:#fff;color:var(--navy);border-color:var(--ctl)}.ui2 .btn.sec:hover{background:var(--grey-bg)}
.ui2 .btn.danger{background:#fff;color:var(--danger);border-color:var(--danger)}.ui2 .btn.danger:hover{background:var(--danger-bg)}
.ui2 .btn.block{width:100%}.ui2 .btn:disabled{opacity:.6;cursor:default}
.ui2 .btn.btn svg{width:18px;height:18px}
.ui2 .actions{display:flex;gap:8px;margin:16px 0 0}.ui2 .actions>*{flex:1;margin:0}.ui2 .actions form{display:flex}.ui2 .actions form .btn{flex:1}
.ui2 .acts2{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}.ui2 .acts2>*{flex:1 1 auto}.ui2 .acts2 form{display:flex}.ui2 .acts2 form .btn{flex:1}
.ui2 .seg{display:flex;flex-wrap:wrap;gap:4px;padding:4px;margin:0 0 16px;background:#E9ECF1;border-radius:var(--r-ctl)}
.ui2 .seg a{flex:1 1 0;min-width:max-content;min-height:44px;gap:6px;border:0;border-radius:9px;background:transparent;color:var(--text2);font-size:.9375rem;font-weight:600;padding:0 12px}
.ui2 .seg a.on{background:#fff;color:var(--navy);box-shadow:inset 0 0 0 1px var(--border)}
.ui2 .seg .ct{font-weight:700;font-variant-numeric:tabular-nums;background:#fff;color:var(--navy);border-radius:999px;padding:0 8px;font-size:.8125rem;line-height:1.5}.ui2 .seg a.on .ct{background:var(--navy-bg)}
.ui2 .group{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-card);overflow:hidden;margin:0 0 16px}
.ui2 .group>*+*{border-top:1px solid var(--border)}
.ui2 .lrow{display:block;padding:12px 16px;color:inherit;text-decoration:none;min-height:44px;min-width:0}
.ui2 a.lrow:hover{background:#F8FAFC}
.ui2 .lrow .top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:2px 12px}
.ui2 .lrow .t1{flex:1 1 9rem;min-width:0;font-weight:600;overflow-wrap:anywhere}
.ui2 .num{font-variant-numeric:tabular-nums;font-weight:700;flex:0 0 auto;text-align:right;overflow-wrap:anywhere}
.ui2 .lrow .t2{margin-top:2px;color:var(--text2);font-size:.875rem}
.ui2 .lrow .tags{margin-top:8px}
.ui2 .kv{padding:12px 16px;gap:16px}.ui2 .kv>:first-child{color:var(--text2);font-size:.875rem}.ui2 .kv+.kv{border-top:1px solid var(--border)}
.ui2 .group .kv>.nm{color:var(--text);font-size:1rem}
.ui2 .facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:16px;padding:16px}
.ui2 .facts small{display:block;color:var(--text2);font-size:.8125rem;font-weight:500}
.ui2 .facts b{display:block;font-size:1.625rem;line-height:1.2;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ui2 .facts b.md{font-size:1.25rem}
.ui2 .group>.facts+.facts{border-top:1px solid var(--border)}
.ui2 details.share>summary{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:44px;padding:8px 16px;font-weight:600;color:var(--navy);cursor:pointer}
.ui2 details.share>summary::after{content:'Show';color:var(--text2);font-size:.875rem;font-weight:500}.ui2 details.share[open]>summary::after{content:'Hide'}
.ui2 details.share .kv{border-top:1px solid var(--border)}
.ui2 .sect{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-card);padding:16px;margin:0 0 16px}
.ui2 .sect>h2{margin:0 0 12px}
.ui2 .f{margin:0 0 16px}.ui2 .sect>.f:last-child,.ui2 .sect>*:last-child{margin-bottom:0}
.ui2 .f>label,.ui2 fieldset legend{display:flex;flex-wrap:wrap;gap:0 6px;align-items:baseline;margin:0 0 6px;padding:0;font-weight:600;font-size:.9375rem}
.ui2 .omk{color:var(--text2);font-weight:400;font-size:.8125rem}
.ui2 .help{margin:6px 0 0;color:var(--text2);font-size:.8125rem}
.ui2 .ferr{margin:6px 0 0;color:var(--danger);font-size:.875rem}
.ui2 fieldset{border:0;margin:0 0 16px;padding:0;min-width:0}
.ui2 input[type=date]:focus-within{outline:2px solid var(--navy);outline-offset:2px}.ui2 textarea{width:100%;min-height:80px;padding:10px 12px;border:1px solid var(--ctl);border-radius:10px;font:inherit;font-size:1rem;color:var(--text);resize:vertical}.ui2 .note{margin:0 0 12px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--text)}.ui2 input:not([type=checkbox]):not([type=radio]),.ui2 select{min-height:44px;padding:10px 12px;border:1px solid var(--ctl);border-radius:10px;font-size:1rem;color:var(--text)}
.ui2 input[type=checkbox],.ui2 input[type=radio]{accent-color:var(--navy)}
.ui2 label.opt{border-radius:10px}.ui2 .mrow{gap:8px;border-top:1px solid var(--border)}.ui2 .mrow:first-child{border-top:0}.ui2 .mrow select{max-width:48%}
.ui2 .filters{gap:8px}
.ui2 .pvbox{background:var(--grey-bg);border-radius:var(--r-ctl);padding:12px 14px;margin:16px 0 0;font-size:.9375rem}.ui2 .pvbox>b{font-size:.8125rem;color:var(--text2);text-transform:uppercase;letter-spacing:.05em}
.ui2 .pvbox p{margin:6px 0 0}.ui2 .pvbox .muted{color:var(--text2);font-size:.875rem}.ui2 .pvbox .warnt{color:var(--warn);font-weight:600}
.ui2 .bn{display:flex;gap:10px;align-items:flex-start;margin:8px 0 16px;padding:12px 14px;border:1px solid;border-radius:var(--r-ctl);font-size:.9375rem;color:var(--text);overflow-wrap:anywhere}
.ui2 .bn svg{margin-top:2px}.ui2 .bn.good{background:var(--pos-bg);border-color:#9AD0A5}.ui2 .bn.good svg{color:var(--pos)}
.ui2 .bn.bad{background:var(--danger-bg);border-color:#F0A3A3}.ui2 .bn.bad svg{color:var(--danger)}
.ui2 .bn.warn{background:var(--warn-bg);border-color:#E7C27A}.ui2 .bn.warn svg{color:var(--warn)}
.ui2 .empty{text-align:center;padding:32px 16px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-card);margin:0 0 16px}
.ui2 .empty b{display:block;font-size:1.0625rem}.ui2 .empty p{margin:4px 0 0;color:var(--text2)}.ui2 .empty .btn{margin-top:16px}
.ui2 .tag{background:var(--pos-bg);color:var(--pos);border-radius:8px;padding:2px 8px;font-size:.75rem;font-weight:600;line-height:1.5}
.ui2 .tag.g{background:var(--grey-bg);color:var(--text2)}.ui2 .tag.navy{background:var(--navy-bg);color:var(--navy)}
.ui2 .tag.red{background:#FEE2E2;color:var(--danger)}.ui2 .tag.lt{background:var(--pos-bg);color:var(--pos)}.ui2 .tag.warn{background:var(--warn-bg);color:var(--warn)}
.ui2 .tags{display:flex;flex-wrap:wrap;gap:6px}
.ui2 .note{margin:8px 0 0;font-size:.875rem;color:var(--text2)}
.ui2 .hint2{margin:0 0 12px;font-size:.875rem;color:var(--text2)}
.ui2 .racts{display:flex;gap:8px;margin-top:12px}.ui2 .racts form{display:flex;flex:1}.ui2 .racts form:first-child:not(:last-child){flex:1.6}.ui2 .racts .btn{flex:1}
.ui2 .zone{margin-top:24px;padding-top:16px;border-top:1px solid var(--border)}.ui2 .zone p{margin:0 0 12px;color:var(--text2);font-size:.875rem}
.ui2 .plain{margin:0 0 16px}
@media(max-width:380px){.ui2 .bar{padding-left:max(12px,env(safe-area-inset-left));padding-right:max(12px,env(safe-area-inset-right));gap:4px}.ui2 .wm{font-size:1.2rem}.ui2 .fam{max-width:30vw;padding:4px 8px}.ui2 main{padding-left:max(12px,env(safe-area-inset-left));padding-right:max(12px,env(safe-area-inset-right))}}
@media(max-width:260px){.ui2 .bar{flex-wrap:wrap;justify-content:flex-end}.ui2 .bar .wm,.ui2 .fam{flex:1 0 100%;max-width:none}.ui2 header{position:static}}
.ui2 .col.wide{max-width:1120px}
.ui2 .strip{display:grid;grid-template-columns:1fr 1fr;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-card);margin:0 0 12px;overflow:hidden}
.ui2 .strip a{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-height:44px;padding:10px 16px;color:inherit;text-decoration:none}.ui2 .strip a+a{border-left:1px solid var(--border)}.ui2 .strip a:hover{background:#F8FAFC}
.ui2 .strip .k{color:var(--text2);font-size:.875rem;font-weight:500}.ui2 .strip b{font-size:1.25rem;font-variant-numeric:tabular-nums}.ui2 .strip a.late b{color:var(--danger)}
.ui2 .month{display:flex;gap:8px;margin:0 0 12px}.ui2 .month input{flex:1;min-width:0;max-width:20rem}
.ui2 .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10.5rem),1fr));gap:12px;margin:0 0 8px}
.ui2 .m{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-card);padding:12px 14px;min-width:0}
.ui2 .m .k{display:flex;align-items:center;gap:6px;color:var(--text2);font-size:.875rem;font-weight:600}.ui2 .m .k svg{color:var(--navy)}
.ui2 .m b{display:block;margin-top:4px;font-size:1.25rem;line-height:1.2;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ui2 .m small{display:block;margin-top:4px;color:var(--text2);font-size:.8125rem;overflow-wrap:anywhere}
.ui2 .dash section>h2:first-child{margin-top:8px}
.ui2 .donut{gap:16px}.ui2 .legend{min-width:0;font-size:.9375rem}.ui2 .legend li{flex-wrap:wrap;gap:2px 8px}.ui2 .legend b{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ui2 .legend .muted{color:var(--text2);font-size:.8125rem}
.ui2 .sect .donut svg{width:140px}
.ui2 .hbar .t{gap:8px;font-size:.9375rem}.ui2 .hbar .t .nm{flex:1 1 6rem;min-width:0}.ui2 .hbar .t b{font-variant-numeric:tabular-nums;overflow-wrap:anywhere;text-align:right}
.ui2 .hbar .t svg{color:var(--text2)}.ui2 .hbar .tr{background:var(--grey-bg)}
.ui2 .lrow.acc{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px}.ui2 .lrow.acc .lead{flex:1 1 11rem;min-width:0;align-items:flex-start}.ui2 .lrow.acc .lead svg{margin-top:2px;color:var(--navy)}
.ui2 .who2{min-width:0}.ui2 .num.neg{color:var(--danger)}
@media(min-width:900px){.ui2 .dash{display:grid;grid-template-columns:1fr 1fr;gap:0 24px;align-items:start}.ui2 .dash .top-blk{grid-column:1/-1}.ui2 .dash .top-blk .metrics{grid-template-columns:repeat(4,1fr)}}
.ui2 .filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px}.ui2 .filters .f{flex:1 1 10rem;margin:0;min-width:0}
.ui2 .amtbox{position:relative}.ui2 .amtbox .cur{position:absolute;left:14px;top:50%;transform:translateY(-50%);font-size:1.5rem;font-weight:700;color:var(--text2)}
.ui2 .amtbox input.amt{padding-left:40px;min-height:56px;font-size:1.75rem;font-weight:700;font-variant-numeric:tabular-nums}
.ui2 input[type=file]{padding:6px 8px}.ui2 input[type=file]::file-selector-button{min-height:32px;margin-right:12px;padding:0 12px;border:1px solid var(--ctl);border-radius:8px;background:#fff;color:var(--navy);font:inherit;font-weight:600;cursor:pointer}
.ui2 .btn.btn.sm{min-height:44px;padding:0 12px;font-size:.875rem}
.ui2 .btn.btn.danger.sm{border-color:transparent;padding:0 8px;margin-left:-8px}.ui2 .btn.btn.danger.sm:hover{border-color:var(--danger)}
.ui2 .eacts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px}.ui2 .eacts form{display:flex}
.ui2 .lrow.ent .lead{display:flex;gap:10px;align-items:flex-start;flex:1 1 9rem;min-width:0}.ui2 .lrow.ent .lead svg{margin-top:2px;color:var(--navy)}
.ui2 .lrow.voided .t1,.ui2 .lrow.voided .num{text-decoration:line-through;color:var(--text2)}
.ui2 .pos{color:var(--pos)}.ui2 .neg{color:var(--danger)}
.ui2 .wcard{margin:0 0 16px}.ui2 .whead{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:4px 12px}
.ui2 .whead .lead{flex:1 1 10rem;min-width:0;align-items:flex-start}.ui2 .whead .lead svg{margin-top:3px;color:var(--navy)}
.ui2 .wcard h2{margin:0;font-size:1.0625rem;overflow-wrap:anywhere}
.ui2 .wbal small,.ui2 .trio small{display:block;color:var(--text2);font-size:.8125rem;font-weight:500}
.ui2 .wbal{text-align:right;margin-left:auto}.ui2 .wbal b{display:block;font-size:1.5rem;line-height:1.2;overflow-wrap:anywhere}
.ui2 .trio{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,7.5rem),1fr));gap:8px 12px;margin:12px 0 0;padding:12px 0 0;border-top:1px solid var(--border)}
.ui2 .trio b{display:block;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;font-size:.9375rem}
.ui2 .wcard .bn{margin:12px 0 0}
.ui2 .wsec{margin:12px 0 0;padding:12px 0 0;border-top:1px solid var(--border)}.ui2 .wsec h3{margin:0 0 6px;font-size:.8125rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--text2)}
.ui2 .wsec p{margin:0 0 8px;overflow-wrap:anywhere}.ui2 .wsec .f{margin-bottom:12px}.ui2 .wsec form>.btn{width:100%}
.ui2 .hero small{display:block;color:var(--text2);font-size:.875rem;font-weight:500}.ui2 .hero b.big{display:block;margin-top:2px;font-size:1.875rem;line-height:1.2;overflow-wrap:anywhere}
.ui2 .trio.two{grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr))}.ui2 .trio small{margin-bottom:2px}.ui2 .hero .trio b{font-size:1rem}
.ui2 input[readonly]{background:var(--canvas);color:var(--text2);border-color:var(--border)}.ui2 .kv b{font-variant-numeric:tabular-nums}.ui2 .kv>:first-child{flex:1 1 0;min-width:0;overflow-wrap:anywhere}.ui2 .kv>b{flex:none;max-width:60%;text-align:right;overflow-wrap:anywhere}.ui2 .lrow .t2 b{font-variant-numeric:tabular-nums}.ui2 .tags.plain{margin:0 0 12px}
.ui2 .lrow.cat{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px}.ui2 .lrow.cat .lead{flex:1 1 10rem;min-width:0;display:flex;gap:10px;align-items:center;flex-wrap:wrap}.ui2 .lrow.cat .lead svg{color:var(--navy);flex:none}.ui2 .lrow.cat.hid .t1{color:var(--text2)}
.ui2 .cacts{display:flex;gap:8px}.ui2 .cacts form{display:flex}
.ui2 .lrow.cur .dsc2{margin-top:8px}.ui2 .dsc2>summary{display:flex;align-items:center;min-height:44px;color:var(--navy);font-weight:600;cursor:pointer}.ui2 .dsc2>form{padding:4px 0 8px}.ui2 .dsc2 .f{margin-bottom:12px}
.ui2 details.dsc{margin:0 0 12px}.ui2 details.dsc>summary{list-style:none;cursor:pointer}.ui2 details.dsc>summary::-webkit-details-marker{display:none}.ui2 details.dsc>form{margin-top:12px}
.ui2 form.inl8{margin-top:8px}.ui2 .lnks{display:flex;flex-wrap:wrap;gap:0 20px}.ui2 .lnks a{display:inline-flex;align-items:center;min-height:44px;color:var(--navy);font-weight:600}.ui2 form>.sect+.btn.sec{width:100%}.ui2 .brk{overflow-wrap:anywhere}.ui2 h3.sub{margin:4px 0 12px;font-size:.9375rem;color:var(--text2);font-weight:600}
.ui2 .picker{margin:0 0 4px}.ui2 .pk{position:relative}.ui2 .pk input{display:block;position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.ui2 .pk span{height:44px;min-width:44px;font-size:.75rem}
.ui2 .pk input:focus-visible+span{outline:2px solid var(--navy);outline-offset:2px}.ui2 .pk input:checked+span{border:2px solid var(--navy);background:var(--navy-bg)}
.ui2 form>.sect>.btn{width:100%}
@media(min-width:361px){.ui2 .trio:not(.two){grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:480px){.ui2 .seg a{padding:0 8px;font-size:.875rem}.ui2 .donut{flex-direction:column;align-items:stretch}.ui2 .sect .donut svg{align-self:center}.ui2 .legend{flex:none;width:100%}}
@media(max-width:699px){.ui2 .metrics.stack{grid-template-columns:1fr}}
@media(max-width:340px){.ui2 .tabs a{font-size:.65rem;padding:0}}
@media(max-width:420px){.ui2 .racts{flex-direction:column}.ui2 .racts form:first-child:not(:last-child){flex:1}}
@media(min-width:900px){.ui2 .tabs a{max-width:180px}.ui2 .tabs{justify-content:center}}
/* Budget (shared additions): progress bar with an "over" state, coverage line, category blocks in the setup form */
.ui2 .pbar{height:10px;margin-top:8px;border-radius:999px;background:#E2E6EB;border:1px solid var(--ctl);box-sizing:border-box;overflow:hidden}.ui2 .pbar i{display:block;height:100%;min-width:2px;border-radius:999px;background:var(--navy)}
.ui2 .pbar.over i{background:var(--danger)}.ui2 .pbar.cov i{background:var(--pos)}.ui2 .pbar.cov.over i{background:var(--pos)}
.ui2 .bhome{margin:0 0 8px}.ui2 .shead{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.ui2 .shead h2{margin:16px 0 8px}.ui2 .blink{display:inline-flex;align-items:center;gap:4px;min-height:44px;text-decoration:none;color:var(--navy);font-weight:600}
.ui2 .hero b.big.num{text-align:left}.ui2 .hero .of{display:block;margin-top:2px;font-size:.9375rem;font-weight:500;color:var(--text2)}.ui2 .covtxt{margin:8px 0 0;font-weight:600;color:var(--text)}
.ui2 .bline .lead{display:flex;gap:10px;align-items:flex-start;flex:1 1 9rem;min-width:0}.ui2 .bline .lead svg{flex:none;margin-top:2px;color:var(--text2)}.ui2 .bline .num{overflow-wrap:anywhere;text-align:right}
.ui2 .bind{margin:12px 0 16px;padding:12px;border:1px solid var(--border);border-radius:12px;background:var(--surface)}.ui2 .bind .bh{font-weight:600;overflow-wrap:anywhere}
.ui2 .bkv{display:grid;grid-template-columns:repeat(auto-fit,minmax(7.5rem,1fr));gap:8px 12px;margin:8px 0 0}.ui2 .bkv dt{font-size:.8125rem;color:var(--text2)}.ui2 .bkv dd{margin:0;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.ui2 .bkv dd.neg{color:var(--danger)}
.ui2 details.barea{border-top:1px solid var(--border);padding:0}.ui2 details.barea>summary{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:8px 0;cursor:pointer;list-style:none;font-weight:600;color:var(--navy)}
.ui2 details.barea>summary::-webkit-details-marker{display:none}.ui2 details.barea>summary::after{content:'';width:8px;height:8px;border-right:2px solid var(--navy);border-bottom:2px solid var(--navy);transform:rotate(45deg);flex:none;margin-right:4px}.ui2 details.barea[open]>summary::after{transform:rotate(-135deg)}
.ui2 details.barea .sub{font-weight:400;font-size:.8125rem;color:var(--text2)}.ui2 .bcat+.bcat{margin-top:16px;padding-top:16px;border-top:1px solid var(--border)}.ui2 .hint2.tight{margin-top:0}
/* Budget V1.1: account selector, selected-account block, account cards (shared tokens only) */
.ui2 details.asel{margin:0 0 12px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-card)}
.ui2 details.asel>summary{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:8px 16px;cursor:pointer;list-style:none;color:var(--navy)}
.ui2 details.asel>summary::-webkit-details-marker{display:none}.ui2 details.asel>summary b{margin-left:auto;overflow-wrap:anywhere;text-align:right}
.ui2 details.asel>summary::after{content:'';width:8px;height:8px;border-right:2px solid var(--navy);border-bottom:2px solid var(--navy);transform:rotate(45deg);flex:none;margin-right:4px}.ui2 details.asel[open]>summary::after{transform:rotate(-135deg)}
.ui2 details.asel .sl{display:flex;align-items:center;gap:8px;color:var(--text2);font-weight:600}
.ui2 details.asel>form{padding:0 16px 16px}.ui2 .asel fieldset{border:0;margin:0 0 12px;padding:0;min-width:0}.ui2 .asel legend{font-weight:600;padding:0;margin-bottom:4px}
.ui2 .asel .acount{font-weight:400;font-size:.8125rem;color:var(--text2);margin-left:6px}
.ui2 .asel .opt{display:flex;align-items:flex-start;gap:10px;min-height:44px;padding:8px 0;cursor:pointer}.ui2 .asel .opt .nm{flex:1;min-width:0;overflow-wrap:anywhere}.ui2 .asel .opt small{display:block;color:var(--text2);font-size:.8125rem;font-weight:400}
.ui2 .asel .actions{flex-wrap:wrap}.ui2 .asel .opt svg{flex:none;margin-top:2px;color:var(--navy)}.ui2 .alist{max-height:16rem;overflow:auto;border-top:1px solid var(--border);padding-top:4px}
.ui2 .bwrap{min-width:0}.ui2 .bsel{padding:0 16px 12px}.ui2 .bsel .sline{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 12px;font-size:.875rem;color:var(--text2)}.ui2 .bsel .sline b{color:var(--text);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ui2 .pbar.sel{height:6px;margin-top:6px}.ui2 .pbar.sel i{background:var(--pos)}.ui2 .bsel details.barea{margin-top:4px}
.ui2 .acard{padding:12px 16px;min-width:0}.ui2 .acard .top{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}.ui2 .acard .t1{flex:1 1 9rem;min-width:0;font-weight:600;overflow-wrap:anywhere}.ui2 .acard .num{margin-left:auto;font-variant-numeric:tabular-nums}
.ui2 .sbar{display:flex;gap:2px;height:10px;margin:8px 0;border-radius:999px;overflow:hidden;background:#E2E6EB;border:1px solid var(--ctl);box-sizing:border-box}.ui2 .sbar i{display:block;min-width:2px}
.ui2 .sbar .e,.ui2 .sleg .e{background:var(--navy)}.ui2 .sbar .v,.ui2 .sleg .v{background:var(--pos)}.ui2 .sbar .n,.ui2 .sleg .n{background:var(--warn)}
.ui2 .sleg{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:.8125rem;color:var(--text2)}.ui2 .sleg b{color:var(--text);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.ui2 .sleg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px}
/* Very narrow screens (phone at 200% zoom): nothing may be wider than the screen. Kept last so it wins. */
.ui2 .bell{width:44px}.ui2 .btn.btn{max-width:100%}.ui2 .num{max-width:100%}.ui2 .actions{flex-wrap:wrap}.ui2 .actions>*{flex:1 1 auto}.ui2 .bkv{grid-template-columns:repeat(auto-fit,minmax(min(7.5rem,100%),1fr))}
.ui2 .donut svg{max-width:100%;height:auto}
@media(max-width:260px){.ui2 .strip{grid-template-columns:1fr}.ui2 .strip a+a{border-left:0;border-top:1px solid var(--border)}}
@media(prefers-reduced-motion:reduce){.ui2 *{transition:none!important;animation:none!important}}
`;
