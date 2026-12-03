(() => {
  const navigation = document.querySelector(".sidebar nav");
  if (!navigation) return;
  const entry = element("button","人工视频交付");
  entry.type = "button";
  entry.hidden = true;
  const upscaleEntry = element("button","视频超分");
  upscaleEntry.type = "button";
  navigation.append(upscaleEntry,entry);
  const dialog = element("dialog");
  dialog.className = "canvas-video-dialog";
  dialog.setAttribute("aria-label","人工视频交付");
  const header = element("div");
  const close = button("关闭",()=>dialog.close());
  const refresh = button("刷新待办",list);
  header.className = "actions";
  header.append(refresh,close);
  const status = element("p");
  status.setAttribute("role","status");
  const content = element("div");
  dialog.append(element("h2","人工视频交付"),header,status,content);
  document.body.append(dialog);

  let epoch = 0;
  let accessEpoch = 0;
  let busy = false;
  let upscaleEpoch = 0, upscaleListRequest = 0;
  function element(tag,text) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    return item;
  }
  function button(title,run) {
    const item = element("button",title);
    item.type = "button";
    item.className = "button secondary";
    item.onclick = run;
    return item;
  }
  async function read(response) {
    const data = await response.json().catch(()=>({}));
    if (!response.ok) throw Error(data.error || "人工视频服务暂不可用。");
    return data;
  }
  const send = async body => read(await requestGeneration("/manual-video",body));

  async function downloadTaskVideo(action,id,name) {
    const response = await requestGeneration("/manual-video",{action,id});
    if (!response.ok) await read(response);
    if (!response.headers.get("content-type")?.startsWith("video/mp4")) throw Error("视频暂时无法下载。");
    download(await response.blob(),name);
  }

  const upscaleDialog = element("dialog");
  upscaleDialog.className = "canvas-video-dialog";
  upscaleDialog.setAttribute("aria-label","视频超分");
  const upscaleStatus = element("p");
  upscaleStatus.setAttribute("role","status");
  const jobsList = element("div");
  const sourceInput = element("input");
  sourceInput.type = "file";
  sourceInput.accept = "video/mp4,.mp4";
  const sourceField = element("label","原视频（MP4，最多 40 MB）");
  sourceField.className = "field";
  sourceField.append(sourceInput);
  const resolutionField = element("label","目标分辨率");
  resolutionField.className = "field";
  const resolutionInput = element("select");
  for (const value of ["1080P","2K","4K"]) resolutionInput.append(new Option(value,value));
  resolutionField.append(resolutionInput);
  let requestId, submitting = false;
  sourceInput.onchange = resolutionInput.onchange = ()=>{ requestId = undefined; };
  const submitUpscale = button("提交超分",async ()=>{
    const file = sourceInput.files[0];
    if (submitting) return;
    if (!file || !/\.mp4$/i.test(file.name) || file.size < 12 || file.size > 40*1024*1024) {
      upscaleStatus.textContent = "请选择 40 MB 以内的 MP4 原视频。";
      return;
    }
    submitting = submitUpscale.disabled = sourceInput.disabled = resolutionInput.disabled = true;
    const turn = upscaleEpoch;
    const query = new URLSearchParams({id:requestId ||= crypto.randomUUID(),resolution:resolutionInput.value,name:file.name});
    upscaleStatus.textContent = "正在上传原视频…";
    try {
      const token = await window.manjuAccountToken();
      if (turn !== upscaleEpoch) return;
      await read(await fetch("/manual-video/upscale?"+query,{
        method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"video/mp4"},body:file
      }));
      if (turn !== upscaleEpoch) return;
      sourceInput.value = "";
      requestId = undefined;
      upscaleStatus.textContent = "已提交，等待管理员处理。";
      await listUpscale();
    } catch (error) { if (turn === upscaleEpoch) upscaleStatus.textContent = error.message; }
    finally { submitting = submitUpscale.disabled = sourceInput.disabled = resolutionInput.disabled = false; }
  });
  submitUpscale.className = "button primary";
  const upscaleActions = element("div");
  upscaleActions.className = "actions";
  upscaleActions.append(submitUpscale,button("刷新任务",listUpscale),button("关闭",()=>upscaleDialog.close()));
  upscaleDialog.append(element("h2","视频超分"),sourceField,resolutionField,upscaleActions,upscaleStatus,jobsList);
  document.body.append(upscaleDialog);
  upscaleEntry.onclick = ()=>{ upscaleDialog.showModal(); void listUpscale(); };
  upscaleDialog.addEventListener("close",()=>{
    upscaleEpoch++;
    requestId = undefined;
    sourceInput.value = "";
    jobsList.replaceChildren();
    upscaleStatus.textContent = "";
  });

  async function listUpscale() {
    const turn = upscaleEpoch, request = ++upscaleListRequest;
    try {
      const {jobs} = await send({action:"list-upscale"});
      if (turn !== upscaleEpoch || request !== upscaleListRequest || !upscaleDialog.open) return;
      jobsList.replaceChildren(element("h3","我的超分任务"));
      if (!jobs.length) jobsList.append(element("p","暂无任务。"));
      for (const job of jobs) {
        const row = element("div");
        row.className = "actions";
        const label = {pending:"待处理",ready:"已完成",failed:"未完成"}[job.state];
        row.append(element("span",job.title + " · " + label));
        if (job.state === "ready") row.append(button("下载成片",async ()=>{
          try { await downloadTaskVideo("download",job.id,job.title.replace(/\.mp4$/i,"")+".mp4"); }
          catch (error) { if (turn === upscaleEpoch) upscaleStatus.textContent = error.message; }
        }));
        jobsList.append(row);
      }
    } catch (error) {
      if (turn === upscaleEpoch && request === upscaleListRequest && upscaleDialog.open) upscaleStatus.textContent = error.message;
    }
  }

  async function checkAccess() {
    const turn = ++accessEpoch;
    entry.hidden = true;
    if (dialog.open) dialog.close();
    if (upscaleDialog.open) upscaleDialog.close();
    try {
      const {admin} = await send({action:"access"});
      if (turn === accessEpoch) entry.hidden = !admin;
    } catch { /* Login controls remain available. */ }
  }
  entry.onclick = ()=>{ dialog.showModal(); void list(); };
  dialog.addEventListener("close",()=>{
    epoch++;
    content.replaceChildren();
    status.textContent = "";
  });

  async function list() {
    if (busy || !dialog.open) return;
    const request = ++epoch;
    content.replaceChildren();
    status.textContent = "正在读取待办…";
    try {
      const {jobs} = await send({action:"list"});
      if (request !== epoch) return;
      status.textContent = jobs.length ? "选择一条任务查看素材并上传成片。" : "暂无待处理的视频。";
      for (const job of jobs) {
        const item = element("div");
        item.className = "actions";
        item.append(button(job.title,()=>detail(job.id)),
          element("small",new Date(job.created_at).toLocaleString("zh-CN")));
        content.append(item);
      }
    } catch (error) { if (request === epoch) status.textContent = error.message; }
  }

  function addImage(src,label) {
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(src || "")) return;
    const image = element("img");
    image.src = src;
    image.alt = label;
    image.style.cssText = "width:min(100%,240px);max-height:150px;object-fit:contain;display:block";
    const link = element("a",label + " · 下载");
    link.href = src;
    link.download = label+"."+src.slice(11,src.indexOf(";")).replace("jpeg","jpg");
    content.append(link,image);
  }

  async function detail(id) {
    if (busy) return;
    const request = ++epoch;
    status.textContent = "正在读取任务素材…";
    try {
      const {job} = await send({action:"detail",id});
      if (request !== epoch) return;
      const {type,prompt,image,references,settings} = job.inputs;
      status.textContent = job.state === "pending" ? "" : "任务已处理。";
      if (type === "upscale") {
        content.replaceChildren(element("h3",job.title),element("p","目标分辨率 "+settings.resolution));
        if (job.state === "pending") content.append(button("下载原视频",async ()=>{
          try { await downloadTaskVideo("upscale-source",id,"原视频-"+id+".mp4"); }
          catch (error) { status.textContent = error.message; }
        }));
      } else {
        const modelName = {"seedance2.0mini":"Seedance 2.0 Mini",h3:"Seedance 2.0"}[settings.model];
        const description = [modelName,settings.resolution,settings.duration ? settings.duration+" 秒" : "",
          settings.audio ? "有声" : ""].filter(Boolean).join(" · ");
        const text = element("textarea");
        text.value = prompt;
        text.readOnly = true;
        text.rows = 6;
        text.style.width = "100%";
        text.setAttribute("aria-label","视频提示词");
        content.replaceChildren(element("h3",job.title),element("p","任务编号 "+job.id),
          element("p",description),text);
        addImage(image,"首帧图");
        references.forEach((src,index)=>addImage(src,"参考图 "+(index+1)));
        if (job.state === "pending" && settings.model === "seedance2.0mini") {
          const copy = button("复制提示词",async ()=>{
            try {
              await navigator.clipboard.writeText(prompt);
              status.textContent = "已复制提示词。";
            } catch {
              text.select();
              status.textContent = "提示词已选中，请按 Ctrl+C 复制。";
            }
          });
          const visit = element("a","打开即梦网页");
          visit.className = "button primary";
          visit.href = "https://jimeng.jianying.com/ai-tool/home/?type=video";
          visit.target = "_blank";
          visit.rel = "noopener noreferrer";
          const actions = element("div");
          actions.className = "actions";
          actions.append(copy,visit);
          content.append(element("p","在即梦选择 Seedance 2.0 Mini 和 "+settings.resolution+"，确认费用后手动提交。"),actions);
        }
      }
      if (job.state !== "pending") return;
      const file = element("input");
      file.type = "file";
      file.accept = "video/mp4,.mp4";
      file.setAttribute("aria-label","选择 MP4 成片，最多 500 MB");
      let uploadId;
      file.onchange = ()=>{ uploadId = undefined; };
      const deliver = button("上传并交付",async ()=>{
        const clip = file.files[0];
        if (!clip || clip.size < 12 || clip.size > 500*1024*1024 || !/\.mp4$/i.test(clip.name)) {
          status.textContent = "请选择 500 MB 以内的 MP4 成片。";
          return;
        }
        uploadId ||= crypto.randomUUID();
        file.disabled = true;
        try { await finish("正在上传成片…",()=>deliverVideo(id,clip,uploadId),"成片已交付。"); }
        finally { file.disabled = false; }
      });
      const fail = button("标记无法完成",async ()=>{
        if (!window.confirm("将此任务标记为无法完成？客户可以重新提交。")) return;
        await finish("正在更新任务…",()=>send({action:"fail",id}),"已标记无法完成。");
      });
      content.append(file,deliver,fail);
    } catch (error) { if (request === epoch) status.textContent = error.message; }
  }

  async function deliverVideo(id,clip,uploadId) {
    const token = await window.manjuAccountToken();
    const headers = {Authorization:"Bearer "+token,"Content-Type":"video/mp4"};
    if (clip.size <= 40*1024*1024) {
      await read(await fetch("/manual-video/upload?id="+encodeURIComponent(id),{method:"POST",headers,body:clip}));
      return;
    }
    const state = await send({action:"begin-delivery",id,uploadId,size:clip.size});
    if (state.state === "ready") return;
    const uploaded = new Set(state.uploaded);
    const count = Math.ceil(clip.size/state.chunkSize);
    for (let part=0; part<count; part++) {
      if (uploaded.has(part)) continue;
      status.textContent = "正在上传成片 " + part + " / " + count + " 段…";
      const query = new URLSearchParams({id,upload:uploadId,part});
      const body = clip.slice(part*state.chunkSize,Math.min((part+1)*state.chunkSize,clip.size));
      await read(await fetch("/manual-video/upload?"+query,{method:"POST",headers,body}));
    }
    status.textContent = "正在核对并交付成片…";
    await send({action:"finish-delivery",id,uploadId});
  }

  async function finish(waiting,operation,done) {
    if (busy) return;
    busy = true;
    status.textContent = waiting;
    try {
      await operation();
      if (dialog.open) {
        content.replaceChildren();
        status.textContent = done;
      }
    } catch (error) { if (dialog.open) status.textContent = error.message; }
    finally { busy = false; }
  }
  window.addEventListener("manju-account-change",checkAccess);
  void checkAccess();
})();
