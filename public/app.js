const $ = s => document.querySelector(s);
const scanBtn=$("#scanBtn"), status=$("#status"), stats=$("#stats"), panel=$("#resultsPanel"), groupsEl=$("#groups"), filter=$("#filter");
let lastResults=null;
function bytes(n){if(n<1024)return `${n} B`;const units=["KB","MB","GB","TB"];let i=-1;do{n/=1024;i++;}while(n>=1024&&i<units.length-1);return `${n.toFixed(n>=10?1:2)} ${units[i]}`;}
function setStatus(msg,err=false){status.textContent=msg;status.className="status"+(err?" error":"");}
function statCard(label,value){return `<div class="stat"><strong>${value}</strong><span>${label}</span></div>`;}
function esc(v){return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function render(data){
  lastResults=data;
  stats.innerHTML=statCard("Bestanden gescand",data.stats.files.toLocaleString())+statCard("Dubbele groepen",data.stats.groups.toLocaleString())+statCard("Bestanden in groepen",data.stats.duplicateFiles.toLocaleString())+statCard("Totale groepsgrootte",bytes(data.stats.duplicateBytes));
  stats.classList.remove("hidden");panel.classList.remove("hidden");
  $("#resultSub").textContent=`Scan: /scan/${data.scanPath||""} · ${data.groups.length} groepen`;
  renderGroups();
}
function renderGroups(){
  const q=filter.value.trim().toLocaleLowerCase();
  const shown=lastResults.groups.filter(g=>g.name.toLocaleLowerCase().includes(q)||g.files.some(f=>f.path.toLocaleLowerCase().includes(q)));
  if(!shown.length){groupsEl.innerHTML='<div class="empty">Geen groepen die aan je filter voldoen.</div>';return;}
  groupsEl.innerHTML=shown.map(g=>`<div class="group"><div class="grouphead"><span class="groupname">${esc(g.name)}</span><span class="tag">${g.count} bestanden</span><span class="tag">${esc(g.extensions.join(" · "))}</span><span class="groupmeta">${bytes(g.totalBytes)}</span></div><table class="filelist"><thead><tr><th>Bestand / locatie</th><th>Extensie</th><th class="size">Grootte</th><th>Actie</th></tr></thead><tbody>${g.files.map(f=>`<tr><td><strong>${esc(f.name)}</strong><br><span style="color:#76868d">${esc(f.path)}</span></td><td>${esc(f.ext)}</td><td class="size">${bytes(f.size)}</td><td><button class="delete-btn" data-file="${esc(f.path)}" title="Verwijder dit bestand">Verwijderen</button></td></tr>`).join("")}</tbody></table></div>`).join("");
}
function csvExport(){
 if(!lastResults)return;
 const rows=[["Groep","Bestandsnaam","Extensie","Pad","Bytes","Gewijzigd"]];
 for(const g of lastResults.groups)for(const f of g.files)rows.push([g.name,f.name,f.ext,f.path,f.size,f.mtime]);
 const csv=rows.map(row=>row.map(v=>`"${String(v).replaceAll('"','""')}"`).join(",")).join("\r\n");
 const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"});
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="duplicate-finder-results.csv";a.click();URL.revokeObjectURL(a.href);
}
scanBtn.addEventListener("click",async()=>{
 scanBtn.disabled=true;scanBtn.textContent="Scannen…";setStatus("Bestanden worden gescand. Bij grote mappen kan dit even duren.");
 panel.classList.add("hidden");stats.classList.add("hidden");
 try{
  const res=await fetch("/api/scan",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({path:$("#scanPath").value.trim(),mode:$("#mode").value})});
  const data=await res.json();if(!res.ok)throw new Error(data.error||"Scanfout");
  render(data);setStatus(`Scan voltooid. ${data.stats.files.toLocaleString()} bestanden doorzocht; ${data.stats.skipped} items overgeslagen (bijvoorbeeld onleesbare mappen of symlinks).`);
 }catch(e){setStatus(e.message,true);}
 finally{scanBtn.disabled=false;scanBtn.textContent="Scan starten";}
});
filter.addEventListener("input",()=>lastResults&&renderGroups());
$("#csvBtn").addEventListener("click",csvExport);
groupsEl.addEventListener("click", async (event) => {
 const btn=event.target.closest(".delete-btn");
 if(!btn)return;
 const relative=btn.dataset.file;
 if(!confirm(`Weet je zeker dat je dit bestand definitief wilt verwijderen?\n\n${relative}\n\nDit kan niet ongedaan worden gemaakt.`))return;
 btn.disabled=true;btn.textContent="Bezig…";
 try{
  const res=await fetch("/api/delete",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({file:relative})});
  const data=await res.json();if(!res.ok)throw new Error(data.error||"Verwijderen mislukt");
  setStatus(`Verwijderd: ${relative}. Resultaten worden opnieuw gescand.`);
  scanBtn.click();
 }catch(e){alert(e.message);btn.disabled=false;btn.textContent="Verwijderen";}
});
