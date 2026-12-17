export const fundCss = `
.fund-doc{color:#183042;font:400 16px/1.52 "Segoe UI",Arial,sans-serif;max-width:900px;min-width:0;margin:auto;overflow-wrap:anywhere;background:#fff;text-align:left}
.fund-doc *{box-sizing:border-box}
.fund-doc .fd-cover{color:#173749;border:0;border-top:5px solid #23665d;padding:16px 0 22px;margin:0;display:block;background:none;position:static;height:auto}
.fund-doc .fd-brand,.fund-doc .fd-stamp{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;color:#30675d;border-bottom:1px solid #c5d9d5;padding-bottom:14px}
.fund-doc .fd-brand strong{font-size:21px;letter-spacing:-.6px}
.fund-doc .fd-label{margin:28px 0 7px;text-transform:uppercase;letter-spacing:1px;font-weight:600;color:#285e56}
.fund-doc h1{font:700 30px/1.18 "Segoe UI",Arial,sans-serif;color:#163448;margin:0 0 9px;letter-spacing:0}
.fund-doc .fd-stamp{margin-top:16px;padding:12px 0 0;border:0;border-top:1px solid #c5d9d5}
.fund-doc .fd-section{margin:0;padding:0;border:0;display:block;background:none}
.fund-doc h2{display:block!important;font:650 18px/1.3 "Segoe UI",Arial,sans-serif;color:#24675e;margin:21px 0 7px;break-after:avoid}
.fund-doc .fd-chapter>h2{font-size:23px;color:#183445;border-top:1px solid #b7d1ca;padding-top:13px;margin-top:28px}
.fund-doc h2 span{color:#257366;font-variant-numeric:tabular-nums;margin-right:10px}
.fund-doc p,.fund-doc td{white-space:pre-wrap;color:#274253;line-height:1.48;orphans:3;widows:3;margin:6px 0;overflow-wrap:anywhere}
.fund-doc .fd-note,.fund-doc .fd-missing{color:#415868}
.fund-doc .fd-note{border-left:3px solid #8ebdb2;padding-left:10px;margin:10px 0 0}
.fund-doc table{width:100%;min-width:0;border:0;border-spacing:0;border-collapse:collapse;table-layout:auto;margin:12px 0;font:inherit;color:inherit;text-align:left;font-variant-numeric:tabular-nums}
.fund-doc th,.fund-doc td{font:inherit;text-align:left;background:none;white-space:pre-wrap;border:0;border-bottom:1px solid #dbe5e5;padding:7px 9px;height:auto;vertical-align:top;text-transform:none;letter-spacing:normal;line-height:1.35}
.fund-doc th{color:#255d55;font-weight:600;background:#eaf4f1}
.fund-doc table[data-size="2"] td:first-child{width:34%;font-weight:600}
.fund-doc table[data-size="2"]:has(tr:nth-child(10)) td:first-child{width:50%;font-weight:400}
.fund-doc table[data-size="4"] td:first-child{width:36%}
.fund-doc table[data-size="7"] th,.fund-doc table[data-size="7"] td{padding:6px}
.fund-doc .fd-row{display:grid;grid-template-columns:1.9fr 1.02fr .92fr .58fr;column-gap:12px;align-items:center;border-bottom:1px solid #dce7e5;padding:7px 4px;font-variant-numeric:tabular-nums;line-height:1.26}
.fund-doc .fd-row>*:nth-child(n+3){text-align:right}
.fund-doc .fd-h{color:#355f5c;font-weight:600;break-after:avoid}
.fund-doc .fd-axis{background:#e6eeee;display:block;position:relative;height:9px;border-radius:2px}
.fund-doc .fd-axis i,.fund-doc .fd-axis b{display:block;border-radius:2px;position:absolute;left:0;top:0;height:100%;background:#318778}
.fund-doc .fd-axis b{top:-3px;height:15px;width:3px;background:#a55b14;margin-left:-1px}
.fund-doc .fd-matrix{max-width:480px;margin:10px 0 6px}
.fund-doc .fd-grid{display:grid;grid-template-columns:31% repeat(3,1fr);gap:4px;text-align:center;align-items:center;margin-bottom:3px}
.fund-doc .fd-grid>span:first-child{text-align:left}
.fund-doc .fd-grid strong{padding:4px;background:#e6f2f0;min-height:28px;color:#244e45}
.fund-doc .fd-grid strong.fd-active{background:#28695e;color:#fff}
.fund-doc .fd-axis-name{margin-left:31%;text-align:center}
.fund-doc tr,.fund-doc .fd-matrix,.fund-doc .fd-row{break-inside:avoid}
@media screen{
 .fund-doc{padding:clamp(14px,3vw,34px);border:1px solid #dce7e5;border-radius:14px;container-type:inline-size;width:100%}
 .fund-doc .fd-wrap{max-width:100%;overflow-x:auto}
 @container (max-width:590px){
  .fund-doc h1{font-size:25px}.fund-doc .fd-chapter>h2{font-size:20px}
  .fund-doc .fd-row{grid-template-columns:minmax(0,1fr) 32% 24%;gap:6px;padding:9px 0}
  .fund-doc .fd-axis{grid-row:2;grid-column:1/-1;margin:4px 0}
  .fund-doc .fd-h span:nth-child(2){display:none}
  .fund-doc table,.fund-doc tbody{display:block;max-width:100%}
  .fund-doc thead{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}
  .fund-doc tr{display:block;padding:8px 0;border-bottom:1px solid #c6dad6}
  .fund-doc table[data-size] td,.fund-doc table[data-size] td:first-child{width:100%;display:grid;grid-template-columns:42% 1fr;border:none;padding:4px 0;gap:7px}
  .fund-doc td:before{content:attr(data-heading);color:#286157;font-weight:500}
  .fund-doc .fd-grid{grid-template-columns:40% repeat(3,1fr)}
  .fund-doc .fd-axis-name{margin-left:40%}
 }
}
@media print{
 .fund-doc{font-size:10.5pt;line-height:1.36;margin:0 auto;-webkit-print-color-adjust:exact;print-color-adjust:exact}
 .fund-doc .fd-cover{break-after:page}
 .fund-doc .fd-brand strong{font-size:18pt}
 .fund-doc .fd-label{margin:63mm 0 5mm;font-size:12pt}
 .fund-doc h1{font-size:28pt}
 .fund-doc .fd-cover p{font-size:13pt}
 .fund-doc .fd-stamp{margin:32mm 0 0}
 .fund-doc .fd-page{break-before:page}
 .fund-doc .fd-chapter>h2{font-size:16pt;margin:16px 0 8px;padding-top:8px}
 .fund-doc h2{font-size:13pt;margin:14px 0 6px}
 .fund-doc p{line-height:1.36;margin:5px 0}
 .fund-doc .fd-row{padding:5px 2px;grid-template-columns:1.82fr 1fr .94fr .51fr}
 .fund-doc .fd-unit{break-inside:avoid}
 .fund-doc .fd-grid strong{min-height:23px;padding:2px}
 .fund-doc .fd-note{margin:7px 0 0}
 .fund-doc table{margin:7px 0}.fund-doc th,.fund-doc td{padding:6px}
 .fund-doc thead{display:table-header-group}
 .fund-doc .fd-chapter:has(>h2:only-child){break-after:avoid}
}
`;
