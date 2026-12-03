(() => {
  const editor = document.querySelector("#workspace");
  const navigation = document.querySelector(".sidebar nav");
  if (!editor || !navigation) return;

  const entry = document.createElement("button");
  entry.type = "button";
  entry.className = "canvas-entry";
  entry.textContent = "无限画布";
  navigation.append(entry);

  const page = document.createElement("section");
  page.className = "canvas-workspace";
  page.hidden = true;
  page.setAttribute("aria-labelledby","canvas-title");
  page.innerHTML = '<header class="canvas-header"><div><span class="canvas-project"></span><h1 id="canvas-title">无限画布</h1></div>' +
    '<button type="button" class="button secondary" data-canvas="back">返回制作</button></header>' +
    '<div class="canvas-tools"><div class="canvas-actions"><button type="button" class="button primary" data-canvas="project-import">一键导入素材</button><select aria-label="选择分镜"></select>' +
    '<button type="button" class="button primary" data-canvas="extract">导入所选分镜</button>' +
    '<button type="button" class="button secondary" data-canvas="shot">添加分镜卡片</button></div>' +
    '<div class="canvas-actions"><button type="button" class="button secondary" data-canvas="text">＋ 文本节点</button>' +
    '<button type="button" class="button secondary" data-canvas="image">导入图片</button><input type="file" accept="image/*" multiple hidden>' +
    '<button type="button" class="button secondary" data-canvas="draw">＋ 图片生成节点</button><button type="button" class="button secondary" data-canvas="video">＋ 视频节点</button><button type="button" class="button quiet" data-canvas="upload-video">导入视频</button><input type="file" accept="video/*,.mp4,.webm,.mov" multiple hidden>' +
    '<button type="button" class="button secondary" data-canvas="link" aria-pressed="false">连线</button>' +
    '<button type="button" class="button secondary" data-canvas="box" aria-pressed="false">框选</button>' +
    '<button type="button" class="button quiet" data-canvas="remove" disabled>删除选中</button>' +
    '<button type="button" class="button quiet" data-canvas="undo" aria-keyshortcuts="Control+Z Meta+Z" title="撤销删除（Ctrl+Z）" disabled>撤销删除</button></div></div>' +
    '<div class="canvas-surface" tabindex="0" aria-label="画布"><canvas class="canvas-lines" aria-hidden="true"></canvas><div class="canvas-world"></div>' +
    '<div class="canvas-empty"><strong>点「一键导入素材」展开项目工作流</strong><span>双击空白处添加节点，或拖入图片和视频。</span></div>' +
    '<canvas class="canvas-map" width="168" height="94" aria-label="工作流总览，点击定位"></canvas><div class="canvas-bottom"><small class="canvas-count"></small><span class="canvas-status" role="status"></span><div class="canvas-zoom">' +
    '<button type="button" class="button quiet" data-canvas="out" aria-label="缩小">−</button>' +
    '<button type="button" class="button quiet" data-canvas="reset" aria-label="恢复百分之百">100%</button>' +
    '<button type="button" class="button quiet" data-canvas="in" aria-label="放大">＋</button>' +
    '<button type="button" class="button quiet" data-canvas="fit">适应内容</button></div></div></div>';
  editor.after(page);
  const videoDialog = document.createElement("dialog");
  videoDialog.className = "canvas-video-dialog";
  videoDialog.setAttribute("aria-label","视频节点设置");
  videoDialog.innerHTML = '<form method="dialog"><button class="button quiet">返回画布</button></form><div class="canvas-video-settings"></div>';
  page.append(videoDialog);
  const videoSettings = videoDialog.querySelector(".canvas-video-settings");
  const jimengDialog = document.createElement("dialog");
  jimengDialog.className = "canvas-video-dialog";
  jimengDialog.setAttribute("aria-label","网页生成");
  page.append(jimengDialog);

  const surface = page.querySelector(".canvas-surface");
  const selectionBox = document.createElement("div");
  selectionBox.className = "canvas-selection-box";
  selectionBox.hidden = true;
  selectionBox.setAttribute("aria-hidden","true");
  surface.append(selectionBox);
  const map = page.querySelector(".canvas-map");
  const count = page.querySelector(".canvas-count");
  let mapView;
  const world = page.querySelector(".canvas-world");
  const lines = page.querySelector(".canvas-lines");
  const empty = page.querySelector(".canvas-empty");
  const status = page.querySelector(".canvas-status");
  const shotSelect = page.querySelector("select");
  const action = name => page.querySelector('[data-canvas="' + name + '"]');
  const width = 232, height = 188;
  const minZoom = .18, maxZoom = 3;
  const maxCards = 200;
  const maxLinks = 500;
  const deletionHistory = new WeakMap();
  const maxUndo = 20;
  const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
  const finite = (value,fallback = 0) => Number.isFinite(value) ? value : fallback;
  const isImage = value => typeof value === "string" && /^data:image\/(?:jpeg|png|webp);base64,/.test(value);
  const isVideo = value => value instanceof Blob && value.size > 0;
  const kinds = {text:"文本",image:"图片",video:"视频",shot:"分镜"};
  let board, picked, linking = false, linkFrom, drag, saveTimer;
  let boxMode = false, boxDrag;
  const boxPicked = new Set();
  const generating = new WeakSet();
  const imageCatalog = JSON.parse(document.querySelector("#shot-image-catalog")?.textContent || "null");
  const cards = new Map();
  const normalized = new WeakSet();
  const ports = {prompt:"文本",frame:"首帧",reference:"参考图"};
  let wireDrag, inspectedVideo;
  let linkPaths = [];
  const videoUrls = new Map();

  function boardForProject() {
    const source = project.canvasBoard;
    if (source && normalized.has(source)) return source;
    const ids = new Set();
    const nodes = Array.isArray(source?.nodes) ? source.nodes.slice(0,maxCards).flatMap(node=>{
      const kind = node?.kind === "note" ? "text" : node?.kind;
      if (!node || typeof node.id !== "string" || ids.has(node.id) || !Object.hasOwn(kinds,kind)) return [];
      ids.add(node.id);
      const image = typeof node.image === "string" ? artSource(node.image) : "";
      return [{id:node.id,kind,x:finite(node.x),y:finite(node.y),
        title:String(node.title || kinds[kind]).slice(0,160), text:String(node.text ?? "").slice(0,12000),
        image:isImage(image) ? image : "", video:kind === "video" && isVideo(node.video) ? node.video : null,
        assetKey:String(node.assetKey || ""),category:String(node.category || ""),generator:Boolean(node.generator),modelId:node.modelId,brief:String(node.brief || "").slice(0,12000),
        shotId:typeof node.shotId === "string" ? node.shotId : "",
        sourceNode:typeof node.sourceNode === "string" ? node.sourceNode : "",
        ...(kind === "video" ? {animationSettings:node.animationSettings,videoName:node.videoName,videoDuration:finite(node.videoDuration),
          videoPoster:isImage(node.videoPoster) ? node.videoPoster : "",wanJob:node.wanJob,
          videoRequestId:node.videoRequestId, manualVideoRequestId:node.manualVideoRequestId, pendingPoster:isImage(node.pendingPoster) ? node.pendingPoster : ""} : {})}];
    }) : [];
    const links = Array.isArray(source?.links) ? source.links.slice(0,maxLinks).filter(link=>
      link && link.from !== link.to && ids.has(link.from) && ids.has(link.to)
    ).map(({from,to,input})=>Object.hasOwn(ports,input) ? {from,to,input} : {from,to}) : [];
    const result = {
      nodes,links,view:{x:finite(source?.view?.x,36),y:finite(source?.view?.y,36),
        z:clamp(finite(source?.view?.z,1),minZoom,maxZoom)}
    };
    normalized.add(result);
    return project.canvasBoard = result;
  }

  function persist() {
    clearTimeout(saveTimer);
    if (board === project.canvasBoard) void save();
  }

  function deferSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist,240);
  }

  function showMessage(text = "") {
    status.textContent = text;
  }

  function fillShotPicker() {
    const previous = shotSelect.value;
    shotSelect.replaceChildren(...project.shots.map((shot,index)=>
      new Option((index + 1) + " · " + (shot.name || "未命名分镜"),String(index))
    ));
    if (previous && Number(previous) < project.shots.length) shotSelect.value = previous;
    else if (project.shots[selected]) shotSelect.value = String(selected);
    action("shot").disabled = !project.shots.length;
    action("extract").disabled = !project.shots.length;
  }

  function open() {
    if (!ready || exportJob || !page.hidden) return;
    board = boardForProject();
    pickNode(null);
    linking = false;
    linkFrom = null;
    editor.closest("main").classList.add("canvas-open");
    navigation.classList.add("canvas-nav-active");
    entry.setAttribute("aria-current","page");
    page.hidden = false;
    page.querySelector(".canvas-project").textContent = project.title || "未命名漫剧";
    fillShotPicker();
    render();
    surface.focus();
  }

  function close(returnFocus = false) {
    if (page.hidden) return;
    palette.hidden=true;
    if (drag) stopDrag(true);
    setBoxMode(false);
    pickNode(null);
    if (videoDialog.open) videoDialog.close();
    if (jimengDialog.open) jimengDialog.close();
    if (referenceDialog.open) referenceDialog.close();
    wireDrag = null;
    persist();
    releaseVideos();
    page.hidden = true;
    editor.closest("main").classList.remove("canvas-open");
    navigation.classList.remove("canvas-nav-active");
    entry.removeAttribute("aria-current");
    if (returnFocus) entry.focus();
  }

  function coordinates(clientX,clientY) {
    const rect = surface.getBoundingClientRect(), {x,y,z} = board.view;
    return {x:(clientX - rect.left - x)/z,y:(clientY - rect.top - y)/z};
  }

  function setPosition(node, card) {
    card.style.left = node.x + "px";
    card.style.top = node.y + "px";
  }

  function drawMap() {
    count.textContent=board.nodes.length+" 个节点 · "+board.links.length+" 条连接";
    map.hidden=!board.nodes.length;
    if (map.hidden) return;
    const ctx=map.getContext("2d");
    if (!ctx) return;
    const {x,y,z}=board.view;
    const left=Math.min(-x/z,...board.nodes.map(n=>n.x)), top=Math.min(-y/z,...board.nodes.map(n=>n.y));
    const right=Math.max((surface.clientWidth-x)/z,...board.nodes.map(n=>n.x+width));
    const bottom=Math.max((surface.clientHeight-y)/z,...board.nodes.map(n=>n.y+height));
    const scale=Math.min((map.width-8)/(right-left),(map.height-8)/(bottom-top));
    mapView={left,top,scale};
    ctx.clearRect(0,0,map.width,map.height);
    for (const node of board.nodes) {
      ctx.fillStyle=assetColors[node.category] || "#7198ce";
      ctx.fillRect(4+(node.x-left)*scale,4+(node.y-top)*scale,width*scale,height*scale);
    }
    ctx.strokeStyle="#dbeafe";
    ctx.strokeRect(4+(-x/z-left)*scale,4+(-y/z-top)*scale,surface.clientWidth/z*scale,surface.clientHeight/z*scale);
  }
  const assetColors={"创意":"#b17ce6","角色":"#efbd54","场景":"#3dd2c4","道具":"#ad8af3","参考":"#80adeb","分镜":"#ef817e","成片":"#65abe1"};
  map.onclick=event=>{
    if (!mapView) return;
    const box=map.getBoundingClientRect();
    const wx=mapView.left+((event.clientX-box.left)*map.width/box.width-4)/mapView.scale;
    const wy=mapView.top+((event.clientY-box.top)*map.height/box.height-4)/mapView.scale;
    board.view.x=surface.clientWidth/2-wx*board.view.z;
    board.view.y=surface.clientHeight/2-wy*board.view.z;
    draw();persist();
  };

  function draw() {
    if (!board || page.hidden) return;
    const {x,y,z} = board.view;
    for (const node of board.nodes) {
      const port = cards.get(node.id)?.querySelector('[data-canvas-input="reference"]');
      if (port) {
        const total = board.links.filter(l=>l.to===node.id && l.input==="reference").length;
        port.textContent = "参考 " + total + "/" + referenceLimit(node);
        port.title = "管理多张参考图（点击上传或选择，连线也可添加）";
      }
    }
    drawMap();
    world.style.transform = "translate(" + x + "px," + y + "px) scale(" + z + ")";
    const spacing = Math.max(10,24 * z);
    surface.style.backgroundSize = spacing + "px " + spacing + "px";
    surface.style.backgroundPosition = x % spacing + "px " + y % spacing + "px";
    action("reset").textContent = Math.round(z*100) + "%";
    const ratio = Math.min(devicePixelRatio || 1,2);
    const w = Math.round(surface.clientWidth * ratio), h = Math.round(surface.clientHeight * ratio);
    if (lines.width !== w) lines.width = w;
    if (lines.height !== h) lines.height = h;
    const ctx = lines.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.clearRect(0,0,surface.clientWidth,surface.clientHeight);
    const nodes = new Map(board.nodes.map(node=>[node.id,node]));
    ctx.lineWidth = 2;
    ctx.strokeStyle = getComputedStyle(surface).getPropertyValue("--accent").trim() || "#b8a6ff";
    linkPaths = [];
    let drawingLink;
    const curve = (ax,ay,bx,by,direction,color) => {
      const bend = Math.max(24,Math.abs(bx-ax)*.42) * direction;
      ctx.strokeStyle = color;
      const path = new Path2D();
      path.moveTo(ax,ay);
      path.bezierCurveTo(ax+bend,ay,bx-bend,by,bx,by);
      ctx.stroke(path);
      if (drawingLink) linkPaths.push({link:drawingLink,path});
    };
    const accent = ctx.strokeStyle;
    for (const link of board.links) {
      drawingLink = link;
      const a = nodes.get(link.from), b = nodes.get(link.to);
      if (!a || !b) continue;
      if (link.input && (b.kind === "video" || b.generator)) {
        curve((a.x+width-11)*z+x,(a.y+17)*z+y,(b.x+11)*z+x,(b.y+portY(link.input))*z+y,1,
          {prompt:"#9475ed",frame:"#2aa991",reference:"#d28b35"}[link.input]);
      } else {
        const left = a.x <= b.x;
        curve((a.x+(left ? width : 0))*z+x,(a.y+height/2)*z+y,
          (b.x+(left ? 0 : width))*z+x,(b.y+height/2)*z+y,left ? 1 : -1,accent);
      }
    }
    drawingLink = null;
    const source = wireDrag && nodes.get(wireDrag.from);
    if (source && wireDrag.moved) {
      const rect = surface.getBoundingClientRect();
      curve((source.x+width-11)*z+x,(source.y+17)*z+y,wireDrag.x-rect.left,wireDrag.y-rect.top,1,accent);
    }
  }

  function portY(input) {
    return 50 + Object.keys(ports).indexOf(input)*27;
  }

  function canConnect(source,input) {
    return input === "prompt" ? ["text","shot"].includes(source?.kind) :
      ["image","shot"].includes(source?.kind) && isImage(source.image);
  }

  function connect(from,target,input) {
    const source = board.nodes.find(node=>node.id === from);
    if (source === target) {showMessage("请选择其他节点作为输入。");return;}
    if (!canConnect(source,input)) {
      showMessage(input === "prompt" ? "文本口接文字或分镜节点。" : "图片口接图片或带图的分镜节点。");
      return;
    }
    const existing = board.links.findIndex(link=>link.from === from && link.to === target.id && link.input === input);
    if (existing >= 0) {
      showMessage("此连接已存在；双击连线可删除。");
      return;
    } else {
      if (input === "reference" && board.links.filter(link=>link.to === target.id && link.input === input).length >= referenceLimit(target)) {
        showMessage(target.generator ? "图片节点最多连接 9 张参考图。" : "视频节点最多连接 5 张参考图。");
        return;
      }
      const previousFrame = input === "frame" && board.links.findIndex(link=>link.to === target.id && link.input === input);
      if (input === "frame" && previousFrame >= 0) board.links.splice(previousFrame,1);
      if (board.links.length >= maxLinks) { showMessage("画布连线数量已满。"); return; }
      board.links.push({from,to:target.id,input});
    }
    linking = false;
    linkFrom = null;
    pickNode(target.id);
    updateSelection();
    draw();
    persist();
    showMessage(existing >= 0 ? "已断开" + ports[input] + "连接。" : "已连接" + ports[input] + "到"+(target.generator?"图片":"视频")+"节点。");
  }

  function referenceLimit(node) { return node.generator ? 9 : 5; }

  const referenceDialog = document.createElement("dialog");
  referenceDialog.className = "canvas-video-dialog canvas-reference-dialog";
  referenceDialog.setAttribute("aria-label","管理参考图");
  page.append(referenceDialog);
  function openReferences(node) {
    const owner = board;
    const valid = () => owner === board && owner === project.canvasBoard && owner.nodes.includes(node) && !page.hidden;
    function refresh() {
      if (!valid()) { referenceDialog.close(); return; }
      referenceDialog.replaceChildren();
      const close = document.createElement("button");
      close.type = "button"; close.className = "button secondary"; close.textContent = "完成";
      close.onclick = () => referenceDialog.close();
      const title = document.createElement("h2");
      const selected = owner.links.filter(l=>l.to===node.id && l.input==="reference");
      title.textContent = "参考图 " + selected.length + " / " + referenceLimit(node);
      const hint = document.createElement("p");
      hint.textContent = "可多选上传，或点击下方图片添加；点击已选图片可移除。";
      const upload = document.createElement("input");
      upload.type = "file"; upload.accept = "image/*"; upload.multiple = true;
      upload.setAttribute("aria-label","批量上传参考图");
      upload.disabled = selected.length >= referenceLimit(node);
      const notice = document.createElement("p"); notice.setAttribute("role","status");
      upload.onchange = async () => {
        upload.disabled = true;
        let added = 0, failed = 0;
        for (const file of [...upload.files]) {
          if (!valid()) break;
          if (owner.nodes.length>=maxCards || owner.links.length>=maxLinks || owner.links.filter(l=>l.to===node.id && l.input==="reference").length>=referenceLimit(node)) break;
          try {
            const image = await compressImage(file);
            if (!valid()) break;
            if (!isImage(image)) throw Error("invalid image");
            if (owner.nodes.length>=maxCards || owner.links.length>=maxLinks || owner.links.filter(l=>l.to===node.id && l.input==="reference").length>=referenceLimit(node)) break;
            const source = add("image",{title:file.name.slice(0,160),image,category:"参考"});
            if (source) { owner.links.push({from:source.id,to:node.id,input:"reference"}); added++; }
          } catch { failed++; }
        }
        if (!valid()) return;
        const remaining = upload.files.length-added-failed;
        render(); persist(); refresh();
        referenceDialog.querySelector('[role="status"]').textContent = "已添加 " + added + " 张" + (failed ? "，读取失败 " + failed + " 张" : "") + (remaining ? "，容量限制未添加 " + remaining + " 张" : "") + "。";
      };
      const grid = document.createElement("div"); grid.className = "canvas-reference-grid";
      for (const source of owner.nodes.filter(n=>n!==node && canConnect(n,"reference"))) {
        const chosen = selected.some(l=>l.from===source.id);
        const button = document.createElement("button"); button.type = "button";
        button.className = "button secondary"; button.setAttribute("aria-pressed",String(chosen));
        button.disabled = !chosen && selected.length>=referenceLimit(node);
        const image = document.createElement("img"); image.src = source.image; image.alt = "";
        const label = document.createElement("span"); label.textContent = (chosen ? "✓ 移除 · " : "添加 · ") + source.title;
        button.append(image,label);
        button.onclick = () => {
          if (!valid()) return;
          if (chosen) removeLink(owner.links.find(l=>l.from===source.id && l.to===node.id && l.input==="reference"));
          else connect(source.id,node,"reference");
          refresh();
        };
        grid.append(button);
      }
      referenceDialog.append(close,title,hint,upload,notice,grid);
    }
    refresh();
    if (valid() && !referenceDialog.open) referenceDialog.showModal();
  }

  function videoInputs(node) {
    const sources = new Map(board.nodes.map(item=>[item.id,item]));
    const wired = input => board.links.filter(link=>link.to===node.id && link.input===input)
      .map(link=>sources.get(link.from)).filter(source=>canConnect(source,input));
    const image = wired("frame")[0]?.image || "";
    const referenceSources = new Map(wired("reference").map(source=>[source.image,source.title]));
    const references = [...referenceSources.keys()];
    const referenceNames = [...referenceSources.values()];
    const wiredPrompt = [...new Set(wired("prompt").map(source=>source.text.trim()).filter(Boolean))].join("\n\n");
    const prompt = node.kind === "video"
      ? [wiredPrompt,node.brief?.trim()].filter(Boolean).join("\n\n") ||
        (image || references.length ? "保持图片中的人物、服装和场景一致，让人物自然微动，镜头平稳，避免变形和突然切换场景。" : "")
      : wiredPrompt;
    return {image,references,referenceNames,prompt};
  }

  function openVideo(node) {
    inspectedVideo = node;
    renderVideoSettings();
    if (!videoDialog.open) videoDialog.showModal();
  }

  function openJimeng(node) {
    const owner = board;
    const inputs = videoInputs(node);
    const current = () => owner === board && owner === project.canvasBoard && owner.nodes.includes(node) && !page.hidden;
    const busy = () => generating.has(node) || node.wanJob || window.manjuCanvasVideo?.isBusy(node);
    const button = (label, handler) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "button secondary";
      el.textContent = label;
      el.onclick = handler;
      return el;
    };
    const close = document.createElement("form");
    close.method = "dialog";
    const back = document.createElement("button");
    back.className = "button quiet";
    back.textContent = "返回画布";
    close.append(back);
    const heading = document.createElement("h2");
    heading.textContent = "Seedream 5.5";
    const hint = document.createElement("p");
    hint.textContent = "在即梦网页选择 Seedream 5.5（1.5K），开启「0积分畅用」，确认价格是 0 后提交。";
    const prompt = document.createElement("textarea");
    prompt.setAttribute("aria-label","生成提示词");
    prompt.placeholder = "输入提示词";
    prompt.value = [inputs.prompt,node.brief].filter(Boolean).join("\n\n").trim();
    const notice = document.createElement("p");
    notice.setAttribute("role","status");
    const copy = button("复制提示词",async ()=>{
      if (!prompt.value.trim()) {notice.textContent = "请先填写提示词。"; return;}
      try {
        await navigator.clipboard.writeText(prompt.value.trim());
        notice.textContent = "已复制提示词。";
      } catch {
        prompt.select();
        notice.textContent = "提示词已选中，请按 Ctrl+C 复制。";
      }
    });
    const visit = document.createElement("a");
    visit.className = "button secondary";
    visit.href = "https://jimeng.jianying.com/ai-tool/home/?type=image";
    visit.target = "_blank";
    visit.rel = "noopener noreferrer";
    visit.textContent = "打开生成网页";
    const refs = document.createElement("div");
    const images = [...new Set([inputs.image,...inputs.references].filter(Boolean))];
    if (images.length) {
      const label = document.createElement("p");
      label.textContent = "保存参考图，到即梦网页上传。";
      refs.append(label);
      images.forEach((image,index)=>{
        const link = document.createElement("a");
        link.className = "button quiet";
        link.href = image;
        link.download = "参考图-" + (index+1) + "." + image.split(/[\/;]/)[1];
        link.textContent = (image === inputs.image ? "保存首帧" : "保存参考图 " + (index+1));
        refs.append(link);
      });
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.hidden = true;
    const importButton = button("导回生成的图片",()=>input.click());
    input.onchange = async ()=>{
      const file = input.files[0];
      input.value = "";
      if (!file || !current()) return;
      if (busy()) {notice.textContent = "此节点还有生成任务，请先处理完。"; return;}
      if (node.image && !window.confirm("要替换此节点的现有成品吗？")) return;
      importButton.disabled = true;
      try {
        if (mediaKind(file) !== "image") throw Error("请选择图片文件。");
        const image = await compressImage(file);
        if (!isImage(image)) throw Error("图片不可用。");
        if (!current() || !jimengDialog.open || !jimengDialog.contains(input)) return;
        if (busy()) throw Error("此节点还有生成任务，请先处理完。");
        node.image = image;
        cards.get(node.id)?.remove();
        cards.delete(node.id);
        if (videoUrls.has(node.id)) URL.revokeObjectURL(videoUrls.get(node.id));
        videoUrls.delete(node.id);
        render();
        await save();
        notice.textContent = "已导回原节点。";
      } catch (error) {
        notice.textContent = error.message || "无法读取或保存成品。";
      } finally {
        importButton.disabled = false;
      }
    };
    const other = button("使用积分生成图片",()=>{
      jimengDialog.close();
      void generateContent(node);
    });
    const content = document.createElement("div");
    content.className = "canvas-jimeng-settings";
    const actions = document.createElement("div");
    actions.className = "canvas-jimeng-actions";
    actions.append(copy,visit,importButton,other);
    content.append(heading,hint,prompt,refs,actions,input,notice);
    jimengDialog.replaceChildren(close,content);
    if (!jimengDialog.open) jimengDialog.showModal();
  }

  function renderVideoSettings() {
    const node = inspectedVideo;
    if (!node) return;
    const context = {
      title:node.title,container:videoSettings,inputs:()=>videoInputs(node),
      exists:()=>project.canvasBoard === board && board.nodes.includes(node),
      render:()=>{
        updateVideoAction(node);
        if (videoDialog.open && inspectedVideo === node) renderVideoSettings();
      },
      completed:()=>{
        const card = cards.get(node.id);
        if (!card) return;
        card.querySelector("video")?.pause();
        card.remove();
        if (videoUrls.has(node.id)) URL.revokeObjectURL(videoUrls.get(node.id));
        videoUrls.delete(node.id);
        cards.delete(node.id);
        render();
      }
    };
    const form = window.manjuCanvasVideo?.generationForm(node,context);
    videoSettings.replaceChildren(form || "当前站点未启用视频生成。");
  }

  window.addEventListener("manju-video-access",()=>{ if (videoDialog.open) renderVideoSettings(); });

  function updateVideoAction(node, button = cards.get(node.id)?.querySelector(".canvas-video-action")) {
    if (button) button.textContent = node.wanJob || window.manjuCanvasVideo?.isBusy(node)
      ? "查看视频任务" : "生成视频";
  }

  function pickNode(id) {
    picked = id;
    boxPicked.clear();
  }

  function updateSelection() {
    for (const [id,card] of cards) {
      card.classList.toggle("is-selected",id===picked || boxPicked.has(id));
      card.classList.toggle("is-link-start",id===linkFrom);
    }
    action("remove").disabled = !picked && !boxPicked.size;
    action("undo").disabled = !deletionHistory.get(board)?.length;
    action("remove").textContent = boxPicked.size > 1 ? "删除选中 (" + boxPicked.size + ")" : "删除选中";
    action("link").setAttribute("aria-pressed",String(linking));
    action("box").setAttribute("aria-pressed",String(boxMode));
    surface.classList.toggle("is-box-selecting",boxMode);
    showMessage(boxPicked.size ? "已框选 " + boxPicked.size + " 个节点。" : boxMode ? "拖动框选节点，再点「删除选中」。" :
      linking ? (linkFrom ? "点选图片或视频节点的输入口。" : "点选连线的起始卡片") : "");
  }

  function interact(node) {
    pickNode(node.id);
    if (linking) {
      if (!linkFrom) linkFrom = node.id;
      else if (linkFrom !== node.id) {
        if (node.kind === "video" || node.generator) {
          const source = board.nodes.find(item=>item.id===linkFrom);
          if (node.kind === "video" && source) {
            connect(linkFrom,node,canConnect(source,"frame") ? "frame" : "prompt");
            return;
          }
          showMessage("请点目标节点左侧的输入口。");
          return;
        }
        const from = linkFrom, to = node.id;
        const existing = board.links.findIndex(link=>(link.from === from && link.to === to) || (link.from === to && link.to === from));
        if (existing >= 0) { showMessage("此连接已存在；双击连线可删除。"); return; }
        else if (board.links.length < maxLinks) board.links.push({from,to});
        linkFrom = null;
        linking = false;
        persist();
        draw();
      }
    }
    updateSelection();
  }

  function releaseVideos() {
    for (const [id,url] of videoUrls) {
      const video = cards.get(id)?.querySelector("video");
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      URL.revokeObjectURL(url);
    }
    videoUrls.clear();
    world.replaceChildren();
    cards.clear();
  }

  function render() {
    for (const [id,card] of cards) {
      if (board.nodes.some(node=>node.id === id)) continue;
      card.querySelector("video")?.pause();
      card.remove();
      if (videoUrls.has(id)) URL.revokeObjectURL(videoUrls.get(id));
      videoUrls.delete(id);
      cards.delete(id);
    }
    for (const node of board.nodes) {
      if (cards.has(node.id)) continue;
      const card = document.createElement("article");
      card.className = "canvas-card canvas-" + node.kind;
      card.dataset.node = node.id;
      card.dataset.category = node.category || node.kind;
      if (assetColors[node.category]) card.style.borderColor=assetColors[node.category];
      card.tabIndex = 0;
      setPosition(node,card);
      const head = document.createElement("div");
      head.className = "canvas-card-head";
      head.textContent = node.kind === "video" ? node.title : (node.category || kinds[node.kind]) + " · " + node.title;
      head.title = node.title;
      card.setAttribute("aria-label",node.title);
      card.append(head);
      if (node.kind !== "video") {
        const out = document.createElement("button");
        out.type = "button";
        out.className = "canvas-port-out";
        out.setAttribute("aria-label",node.title+" · 输出");
        out.title = "拖到空白处创建视频，或连接已有视频输入口";
        out.onclick = ()=>{
          if (boxMode) return;
          linking = linkFrom !== node.id;
          linkFrom = linking ? node.id : null;
          updateSelection();
        };
        out.onpointerdown = event=>{
          if (event.button === 0 && !boxMode) wireDrag = {from:node.id,pointer:event.pointerId,x:event.clientX,y:event.clientY};
        };
        card.append(out);
      }
      if (node.kind === "video" || node.generator) {
        if (node.kind === "video") {
          const generate = document.createElement("button");
          generate.type = "button";
          generate.className = "button primary canvas-extract canvas-video-action";
          updateVideoAction(node,generate);
          generate.onclick = ()=>openVideo(node);
          card.append(generate);
        }
        for (const [input,label] of Object.entries(ports)) {
          if (node.generator && input === "frame") continue;
          const port = document.createElement("button");
          port.type = "button";
          port.className = "canvas-port-in";
          port.dataset.canvasInput = input;
          port.setAttribute("aria-label","连接" + label);
          port.textContent = label;
          port.title = "连接"+label+"；双击连线可删除";
          port.style.top = portY(input)+"px";
          port.onclick = ()=>linkFrom ? connect(linkFrom,node,input) : input === "reference" ? openReferences(node) : showMessage("先点素材节点右上角的输出圆点。");
          card.append(port);
        }
      }
      if (node.kind === "text") {
        const input = document.createElement("textarea");
        input.setAttribute("aria-label","文本节点内容");
        input.placeholder = "写下灵感或镜头备注…";
        input.maxLength = 12000;
        input.value = node.text;
        input.oninput = () => { node.text = input.value; deferSave(); };
        card.append(input);
      } else {
        if (node.kind === "video" && isVideo(node.video)) {
          const video = document.createElement("video");
          const url = URL.createObjectURL(node.video);
          videoUrls.set(node.id,url);
          video.controls = true;
          video.playsInline = true;
          video.preload = "none";
          video.poster = node.videoPoster || node.image;
          video.addEventListener("error",()=>showMessage("无法播放此视频，请试试 H.264 MP4 或 WebM。"));
          video.src = url;
          card.insertBefore(video,card.querySelector(".canvas-extract"));
        } else if (node.image) {
          const image = document.createElement("img");
          image.src = node.image;
          image.alt = "";
          image.draggable = false;
          card.insertBefore(image,card.querySelector(".canvas-video-action"));
        } else if (node.kind === "video") {
          const placeholder = document.createElement("div");
          placeholder.className = "canvas-video-placeholder";
          placeholder.textContent = "待导入视频";
          card.insertBefore(placeholder,card.querySelector(".canvas-video-action"));
        }
        if (node.kind === "shot") {
          const details = document.createElement("p");
          details.textContent = node.text;
          card.append(details);
          const extract = document.createElement("button");
          extract.type = "button";
          extract.className = "button secondary canvas-extract";
          extract.textContent = "一键导入素材";
          extract.onclick = () => extractShot(node);
          const build = document.createElement("button");
          build.type = "button";
          build.className = "button primary canvas-extract";
          build.textContent = "创建视频工作流";
          build.onclick = ()=>videoFrom(node,{x:node.x+width*1.5+80,y:node.y+height/2});
          const row = document.createElement("div");
          row.className = "canvas-shot-actions";
          row.append(extract,build);
          card.append(row);
        }
      }
      if (node.kind === "text" || node.generator) {
        const imageMode = Boolean(node.generator);
        if (imageMode) {
          card.classList.add("canvas-image-generator");
          const brief=document.createElement("textarea");
          brief.value=node.brief || "";
          brief.maxLength=12000;
          brief.placeholder="描述画面，或连接文本节点";
          brief.setAttribute("aria-label","画面描述");
          brief.oninput=()=>{node.brief=brief.value;deferSave();};
          card.append(brief);
          if (imageCatalog) {
            const select=document.createElement("select");
            select.setAttribute("aria-label","图片模型");
            select.append(...imageCatalog.models.map(m=>new Option(m.name+" · "+m.points+"积分",m.id)));
            select.value=node.modelId || imageCatalog.defaultId;
            select.onchange=()=>{node.modelId=select.value;deferSave();};
            card.append(select);
          }
        }
        const run=document.createElement("button");
        run.type="button";
        run.className="button primary canvas-extract";
        run.textContent=generating.has(node)?"生成中…":imageMode?"生成分镜图":"生成剧本";
        run.disabled=generating.has(node);
        run.onclick=()=>imageMode ? openJimeng(node) : generateContent(node);
        card.append(run);
      }
      card.addEventListener("focusin",()=>{
        if (!linking && !boxMode) { pickNode(node.id); updateSelection(); }
      });
      cards.set(node.id,card);
      world.append(card);
    }
    empty.hidden = board.nodes.length > 0;
    updateSelection();
    draw();
  }

  function add(kind, payload, position) {
    if (board.nodes.length >= maxCards) { showMessage("当前项目已添加 200 张卡片。"); return null; }
    const rect = surface.getBoundingClientRect();
    const center = position ?? coordinates(rect.left + rect.width*.48,rect.top + rect.height*.43);
    const baseX = Math.round(center.x - width/2), baseY = Math.round(center.y - height/2);
    let x = baseX, y = baseY;
    if (position) {
      while (board.nodes.some(node=>Math.abs(node.x-x)<26 && Math.abs(node.y-y)<26)) { x+=32; y+=32; }
    } else {
      let cell = 0;
      const columns = surface.clientWidth > 820 ? [0,1,-1] : [0,1];
      while (board.nodes.some(node=>Math.abs(node.x-x)<width+16 && Math.abs(node.y-y)<height+16)) {
        cell++;
        x = baseX + columns[cell % columns.length]*(width+28);
        y = baseY + Math.floor(cell/columns.length)*(height+28);
      }
    }
    const node = {id:crypto.randomUUID(),kind,x,y,title:"",text:"",image:"",video:null,...payload};
    board.nodes.push(node);
    pickNode(node.id);
    return node;
  }

  async function generateContent(node) {
    if (generating.has(node)) return;
    const owner=board;
    const imageMode=Boolean(node.generator);
    const inputs=videoInputs(node);
    const prompt=imageMode ? [inputs.prompt,node.brief].filter(Boolean).join("\n\n") : node.text;
    if (!prompt.trim()) {showMessage(imageMode?"请输入画面描述或连接文本节点。":"先写下故事点子。");return;}
    if (!imageMode && owner.nodes.length>=maxCards) {showMessage("请先腾出一个节点位置。");return;}
    const route=imageMode?"/shot-image":"/write-story";
    const model=imageMode && imageCatalog?.models.find(m=>m.id===(node.modelId || imageCatalog.defaultId));
    const fee=model?model.name+" · "+model.points+" 积分":generationFee(route);
    if (!window.confirm((imageMode?"生成一张分镜图？":"根据当前文本生成剧本？")+" "+fee)) return;
    generating.add(node);
    const refresh=()=>{
      if (page.hidden || owner!==board) return;
      cards.get(node.id)?.remove();
      cards.delete(node.id);
      render();
    };
    refresh();
    try {
      const response=await requestGeneration(route,{...modelRoute(imageMode?"image":"text"),
        prompt:imageMode?prompt:"请根据以下创意写出可拍摄的分镜剧本，包含动作、对白和场景。\n"+prompt,
        ...(imageMode?{refs:inputs.references}:{}),...(model?{shotImageModel:model.id,quotedPoints:model.points}:{})});
      const result=await response.json();
      if (!response.ok) throw Error(result.error || "生成失败。");
      if (owner!==project.canvasBoard || !owner.nodes.includes(node)) {
        if (imageMode && result.image) download(await (await fetch(result.image)).blob(),"分镜图.png");
        else if (result.screenplay) showText("生成的剧本",result.screenplay);
        return;
      }
      if (imageMode) {
        if (!isImage(result.image)) throw Error("未收到可用的分镜图。");
        node.image=result.image;
      } else {
        if (!result.screenplay) throw Error("未收到剧本。");
        if (owner.nodes.length>=maxCards || result.screenplay.length>12000) {showText("生成的剧本",result.screenplay);return;}
        const output=add("text",{title:"分镜剧本",text:result.screenplay},{x:node.x+width*1.5+64,y:node.y+height/2});
        if (owner.links.length<maxLinks) owner.links.push({from:node.id,to:output.id});
        if (!page.hidden) fit([node,output]);
      }
      await save();
    } catch(error) {notify(error.message);}
    finally {generating.delete(node);refresh();}
  }

  function videoFrom(source, position) {
    const inputs = [];
    if (canConnect(source,"prompt")) inputs.push([source,"prompt"]);
    if (canConnect(source,"frame")) inputs.push([source,"frame"]);
    const shot = source.kind === "shot" && project.shots.find(item=>item.canvasSourceId && item.canvasSourceId === source.shotId);
    const attached = board.links.filter(link=>link.to===source.id).map(link=>board.nodes.find(n=>n.id===link.from))
      .filter(n=>n?.kind==="image" && isImage(n.image));
    const refs = [...new Set([shot?.sceneRef,shot?.visualRef,...attached.map(n=>n.image)].filter(isImage))].slice(0,5);
    const existing = refs.map(image=>board.nodes.find(item=>item.kind==="image" && item.image===image && (item.sourceNode===source.id || attached.includes(item))));
    const missing = existing.filter(item=>!item).length;
    if (board.nodes.length+1+missing>maxCards || board.links.length+inputs.length+refs.length>maxLinks) {
      showMessage("节点或连线已满，请先整理画布。");
      return;
    }
    const video = add("video",{title:source.title+" · 视频"},position);
    refs.forEach((image,index)=>{
      const ref = existing[index] || add("image",{title:source.title+" · 参考图 "+(index+1),image,sourceNode:source.id},
        {x:source.x+width/2,y:source.y+height/2+(index+1)*(height+36)});
      inputs.push([ref,"reference"]);
    });
    for (const [item,input] of inputs) board.links.push({from:item.id,to:video.id,input});
    linking=false;
    linkFrom=null;
    pickNode(video.id);
    render();
    fit([source,video,...inputs.map(([item])=>item)]);
    showMessage("视频节点已就绪，点「生成视频」准备素材。");
  }

  function shotText(shot) {
    return [shot.direction,shot.line].filter((text,index,values)=>text?.trim() && values.indexOf(text) === index).join("\n\n");
  }

  function shotImage(shot) {
    return [shot.image,shot.videoPoster].map(src=>artSource(src || "")).find(isImage) || "";
  }

  function extractShot(node, selectedShot = null, index = -1) {
    const legacy = /^第 (\d+) 镜 · (.*)$/.exec(node?.title || "");
    const candidate = legacy && project.shots[Number(legacy[1])-1];
    const shot = selectedShot || (node?.shotId ? project.shots.find(shot=>shot.canvasSourceId === node.shotId) :
      candidate && (candidate.name || "未命名分镜") === legacy[2] ? candidate : null);
    const text = (shot && shotText(shot)) || node?.text || "";
    const image = shot ? shotImage(shot) : node?.image;
    const choices = [
      ["text","分镜文字",text.trim() && {text:text.slice(0,12000)}],
      ["image","首帧图",isImage(image) && {image}],
      ["video","分镜视频",isVideo(shot?.video) && {video:shot.video,image:isImage(image) ? image : ""}],
      ["image","场景参考图",isImage(shot?.sceneRef) && {image:shot.sceneRef}],
      ["image","画面参考图",isImage(shot?.visualRef) && {image:shot.visualRef}]
    ];
    const available = choices.filter(([, ,payload])=>payload);
    const existing = node ? board.nodes.filter(item=>item.sourceNode === node.id) : [];
    const missing = available.filter(([kind,title])=>!existing.some(item=>item.kind === kind &&
      item.title.endsWith(" · " + title)));
    if (!missing.length) {
      if (existing.length) fit([node,...existing]);
      showMessage(available.length ? "该分镜的素材已在画布上。" : "该分镜暂无可导入的素材。");
      return;
    }
    if (missing.length + Number(!node) > maxCards-board.nodes.length) {
      showMessage("画布空间不足，请删除部分节点后重新导入。");
      return;
    }
    if (!node) node = addShotCard(shot,index);
    if (shot && !node.shotId) node.shotId = shot.canvasSourceId ||= crypto.randomUUID();
    const added = missing.map(([kind,title,payload],index)=>{
      const x = node.x + width + 64;
      let y = node.y + index*(height+32);
      while (board.nodes.some(item=>Math.abs(item.x-x)<width+18 && Math.abs(item.y-y)<height+18)) y += height+32;
      return add(kind,{title:node.title.slice(0,157-title.length) + " · " + title,sourceNode:node.id,...payload},
        {x:x+width/2,y:y+height/2});
    });
    for (const item of added) {
      if (board.links.length < maxLinks) board.links.push({from:node.id,to:item.id});
    }
    pickNode(node.id);
    render();
    fit([node,...existing,...added]);
    showMessage("已导入" + missing.map(([,title])=>title).join("、") + (shot && !shot.video ? "。本镜暂无视频。" : "。"));
  }

  function mediaKind(file) {
    if (file.type.startsWith("image/") || /\.(?:avif|gif|jpe?g|png|webp)$/i.test(file.name)) return "image";
    if (file.type.startsWith("video/") || /\.(?:mp4|webm|m4v|mov)$/i.test(file.name)) return "video";
    return null;
  }

  async function importMedia(files, position, kind) {
    const target = board;
    let imported = 0, failed = 0;
    showMessage("正在读取素材…");
    for (const file of files) {
      if (target !== board || target !== project.canvasBoard || page.hidden || target.nodes.length >= maxCards) break;
      try {
        const type = kind || mediaKind(file);
        let payload;
        if (type === "image") {
          const image = await compressImage(file);
          if (!isImage(image)) throw Error("图片不可用");
          payload = {image};
        } else if (type === "video") {
          const clip = await loadClip(file);
          releaseClip(clip);
          payload = {video:file.type.startsWith("video/") ? file : file.slice(0,file.size,"application/octet-stream")};
        } else { failed++; continue; }
        if (target === board && target === project.canvasBoard && !page.hidden &&
            add(type,{title:file.name.slice(0,160),...payload},position)) imported++;
      } catch { failed++; }
    }
    if (target !== board || target !== project.canvasBoard || page.hidden) return;
    render();
    persist();
    const remaining = files.length-imported-failed;
    showMessage("已导入 " + imported + " 个素材" + (failed ? "，" + failed + " 个无法读取" : "") +
      (remaining ? "，" + remaining + " 个未添加（画布最多 200 个节点）" : "") + "。");
  }

  function zoomTo(z, clientX,clientY) {
    const rect = surface.getBoundingClientRect();
    const px = clientX ?? rect.left + rect.width/2, py = clientY ?? rect.top + rect.height/2;
    const before = coordinates(px,py);
    board.view.z = clamp(z,minZoom,maxZoom);
    board.view.x = px - rect.left - before.x*board.view.z;
    board.view.y = py - rect.top - before.y*board.view.z;
    draw();
    deferSave();
  }

  function fit(nodes = board.nodes) {
    if (!nodes.length) {
      board.view = {x:36,y:36,z:1};
    } else {
      const left = Math.min(...nodes.map(node=>node.x)), top = Math.min(...nodes.map(node=>node.y));
      const w = Math.max(...nodes.map(node=>node.x+width))-left;
      const h = Math.max(...nodes.map(node=>node.y+height))-top;
      const z = clamp(Math.min((surface.clientWidth-70)/w,(surface.clientHeight-108)/h,1),minZoom,maxZoom);
      board.view = {z,x:(surface.clientWidth-w*z)/2-left*z,y:(surface.clientHeight-45-h*z)/2-top*z};
    }
    draw();
    persist();
  }

  function rememberDeletion(nodes, links) {
    const history = deletionHistory.get(board) || [];
    history.push({nodes,links});
    if (history.length > maxUndo) history.shift();
    deletionHistory.set(board,history);
  }

  function undoDeletion() {
    if (drag || boxDrag || wireDrag || page.hidden) return;
    const history = deletionHistory.get(board);
    const last = history?.at(-1);
    if (!last) return;
    const nodesById = new Map(board.nodes.map(node=>[node.id,node]));
    const missing = last.nodes.filter(({node})=>!nodesById.has(node.id));
    if (board.nodes.length + missing.length > maxCards) {
      showMessage("画布节点数量已达上限，无法恢复这次删除。");
      return;
    }
    for (const {node,index} of missing) {
      board.nodes.splice(index,0,node);
      nodesById.set(node.id,node);
    }
    let restoredLinks = 0, skippedLinks = 0;
    for (const {link,index} of last.links) {
      const to = nodesById.get(link.to);
      const samePort = board.links.filter(item=>item.to===link.to && item.input===link.input);
      if (samePort.some(item=>item.from===link.from)) continue;
      if (!to || !nodesById.has(link.from) || board.links.length >= maxLinks ||
          (link.input === "frame" && samePort.length) ||
          (link.input === "reference" && samePort.length >= referenceLimit(to))) {
        skippedLinks++;
        continue;
      }
      board.links.splice(index,0,link);
      restoredLinks++;
    }
    history.pop();
    pickNode(null);
    setBoxMode(false);
    render();
    persist();
    surface.focus();
    const summary = [missing.length && missing.length+" 个节点",restoredLinks && restoredLinks+" 条连线"].filter(Boolean).join("、");
    showMessage((summary ? "已恢复 " + summary + "。" : "没有可恢复的节点或连线。") +
      (skippedLinks ? skippedLinks + " 条连线因连接冲突或容量限制未恢复。" : ""));
  }

  function removeSelected() {
    const ids = boxPicked.size ? boxPicked : new Set(picked ? [picked] : []);
    if (!ids.size) return;
    const selectedNodes = board.nodes.filter(node=>ids.has(node.id));
    if (selectedNodes.some(node=>generating.has(node) || node.wanJob || window.manjuCanvasVideo?.isBusy(node))) {
      showMessage("选中节点有未完成的生成任务，请先等待完成或重新框选。");
      return;
    }
    const removedNodes = board.nodes.flatMap((node,index)=>ids.has(node.id) ? [{node,index}] : []);
    const removedLinks = board.links.flatMap((link,index)=>ids.has(link.from) || ids.has(link.to) ? [{link,index}] : []);
    rememberDeletion(removedNodes,removedLinks);
    board.nodes = board.nodes.filter(node=>!ids.has(node.id));
    board.links = board.links.filter(link=>!ids.has(link.from) && !ids.has(link.to));
    if (ids.has(linkFrom)) linkFrom = null;
    pickNode(null);
    setBoxMode(false);
    render();
    persist();
    surface.focus();
  }

  function setBoxMode(active) {
    if (boxDrag) finishBox();
    boxMode = active;
    if (active) {
      linking = false;
      linkFrom = null;
      pickNode(null);
    }
    updateSelection();
  }

  function boxBounds(x1,y1,x2,y2) {
    return {left:Math.min(x1,x2),top:Math.min(y1,y2),right:Math.max(x1,x2),bottom:Math.max(y1,y2)};
  }

  function nodesInBox(nodes,box) {
    return nodes.filter(node=>node.x < box.right && node.x+width > box.left &&
      node.y < box.bottom && node.y+height > box.top).map(node=>node.id);
  }

  function boxPoint(event,rect) {
    return {x:clamp(event.clientX,rect.left,rect.right),y:clamp(event.clientY,rect.top,rect.bottom)};
  }

  function drawBox(event) {
    const rect = surface.getBoundingClientRect();
    const point = boxPoint(event,rect);
    const bounds = boxBounds(boxDrag.x-rect.left,boxDrag.y-rect.top,point.x-rect.left,point.y-rect.top);
    selectionBox.style.left = bounds.left+"px";
    selectionBox.style.top = bounds.top+"px";
    selectionBox.style.width = bounds.right-bounds.left+"px";
    selectionBox.style.height = bounds.bottom-bounds.top+"px";
    selectionBox.hidden = false;
  }

  function finishBox(event) {
    const {pointer,x,y} = boxDrag;
    boxDrag = null;
    selectionBox.hidden = true;
    if (event && Math.abs(event.clientX-x) >= 3 && Math.abs(event.clientY-y) >= 3) {
      const point = boxPoint(event,surface.getBoundingClientRect());
      const start = coordinates(x,y), end = coordinates(point.x,point.y);
      const bounds = boxBounds(start.x,start.y,end.x,end.y);
      for (const id of nodesInBox(board.nodes,bounds)) boxPicked.add(id);
    }
    if (surface.hasPointerCapture(pointer)) surface.releasePointerCapture(pointer);
    updateSelection();
  }

  function stopDrag(finish) {
    const previous = drag;
    if (!previous) return;
    drag = null;
    surface.classList.remove("is-dragging");
    if (surface.hasPointerCapture(previous.pointer)) surface.releasePointerCapture(previous.pointer);
    if (finish && previous.moved) persist();
  }

  entry.onclick = open;
  navigation.querySelectorAll("[data-step]").forEach(button=>button.addEventListener("click",()=>close(),{capture:true}));
  action("back").onclick = ()=>close(true);
  action("text").onclick = ()=>{
    const node = add("text",{title:"新文本"});
    if (!node) return;
    render();
    persist();
    cards.get(node.id)?.querySelector("textarea").focus();
  };
  function addDrawing(position) {
    if (!add("image",{title:"分镜图生成",generator:true,brief:""},position)) return;
    render();
    persist();
  }
  action("draw").onclick=()=>addDrawing();
  action("video").onclick = ()=>{
    const node = add("video",{title:"视频生成"});
    if (!node) return;
    render();
    fit();
    showMessage("把素材节点的输出连到视频节点，再点「生成视频」。");
  };
  let imagePlacement;
  for (const kind of ["image","video"]) {
    const button = action(kind === "video" ? "upload-video" : kind), input = button.nextElementSibling;
    button.onclick = ()=>{ imagePlacement=undefined; input.click(); };
    input.onchange = ()=>{
      const files = [...input.files];
      input.value = "";
      if (files.length) void importMedia(files,kind==="image"?imagePlacement:undefined,kind);
      imagePlacement=undefined;
    };
  }
  function shotTitle(shot,index) {
    return ("第 " + (index+1) + " 镜 · " + (shot.name || "未命名分镜")).slice(0,160);
  }

  function addShotCard(shot,index) {
    return add("shot",{title:shotTitle(shot,index),text:shotText(shot).slice(0,12000),
      image:shotImage(shot),shotId:shot.canvasSourceId ||= crypto.randomUUID()});
  }

  action("project-import").onclick=()=>{
    const specs=new Map(), edges=[];
    function spec(key,category,col,payload,kind=payload.image?"image":"text") {
      if (!specs.has(key)) specs.set(key,{assetKey:key,category,col,kind,...payload});
      return key;
    }
    const idea=(project.author?.idea || project.screenplay || "").trim();
    const root=spec("idea","创意",0,{title:"创意提示词",text:(idea || project.title || "").slice(0,12000)});
    for (const role of project.roles || []) {
      const image=[role.sheet,role.image].find(isImage);
      const key=spec("role:"+role.id,"角色",1,{title:role.name,text:role.notes || "",image:image || ""});
      edges.push([root,key]);
    }
    project.shots.forEach((shot,i)=>{
      const id=shot.canvasSourceId ||= crypto.randomUUID();
      const frame=spec("shot:"+id,"分镜",3,{shotId:id,title:shotTitle(shot,i),text:shotText(shot).slice(0,12000),image:shotImage(shot)},"shot");
      const sources=(shot.roleIds || []).map(r=>"role:"+r).filter(k=>specs.has(k));
      for (const [category,name,img] of [["场景",shot.sceneName,shot.sceneRef],["道具",shot.propState,""],["参考","",shot.visualRef]]) {
        if (!name && !isImage(img)) continue;
        const key=category+":"+(img?id:name);
        sources.push(spec(key,category,2,{title:name || category+" · "+(i+1),text:name || "",image:isImage(img)?img:""}));
      }
      for (const key of sources) {
        edges.push([root,key],[key,frame]);
      }
      if (!sources.length) edges.push([root,frame]);
      if (isVideo(shot.video)) edges.push([frame,spec("clip:"+id,"成片",4,{title:shotTitle(shot,i),video:shot.video,image:shotImage(shot)},"video")]);
    });
    if (specs.size===1 && !idea) {showMessage("当前项目暂无可导入的素材。");return;}
    const used=new Map();
    for (const [key,item] of specs) {
      const old=board.nodes.find(n=>n.assetKey===key || (item.kind==="shot" && n.kind==="shot" && n.shotId===item.shotId));
      if (old) used.set(key,old);
    }
    const pairs=[...new Set(edges.map(pair=>JSON.stringify(pair)))].map(v=>JSON.parse(v)).filter(([a,b])=>
      !board.links.some(l=>l.from===used.get(a)?.id && l.to===used.get(b)?.id));
    const added=specs.size-used.size;
    if (added+board.nodes.length>maxCards || pairs.length+board.links.length>maxLinks) {showMessage("项目超过画布容量，请使用「导入所选分镜」。");return;}
    const other=board.nodes.filter(n=>!n.assetKey && ![...used.values()].includes(n));
    const left=other.length?Math.max(...other.map(n=>n.x))+width+80:0;
    const rows=new Map();
    for (const [key,{col,...item}] of specs) {
      const row=rows.get(col) || 0;
      rows.set(col,row+1);
      const old=used.get(key);
      if (old) {old.assetKey=key;continue;}
      const x=left+col*(width+90);
      let y=row*(height+35);
      while (board.nodes.some(n=>Math.abs(n.x-x)<width+10 && Math.abs(n.y-y)<height+10)) y+=height+35;
      used.set(key,add(item.kind,item,{x:x+width/2,y:y+height/2}));
    }
    for (const [a,b] of pairs) board.links.push({from:used.get(a).id,to:used.get(b).id});
    render();fit([...used.values()]);
    showMessage(added?"已导入 "+added+" 个节点，新增 "+pairs.length+" 条连接。":"项目素材已在画布上。");
  };

  action("extract").onclick = ()=>{
    const index = Number(shotSelect.value), shot = project.shots[index];
    if (!shot) return;
    const node = board.nodes.find(item=>item.kind === "shot" && (item.shotId ?
      item.shotId === shot.canvasSourceId : item.title === shotTitle(shot,index)));
    extractShot(node,shot,index);
  };
  action("shot").onclick = ()=>{
    const index = Number(shotSelect.value), shot = project.shots[index];
    if (!shot) return;
    const node = addShotCard(shot,index);
    if (!node) return;
    render();
    persist();
    cards.get(node.id)?.focus();
  };
  action("link").onclick = ()=>{
    if (boxMode || boxPicked.size) { pickNode(null); setBoxMode(false); }
    linking = !linking;
    linkFrom = null;
    updateSelection();
  };
  action("box").onclick = ()=>setBoxMode(!boxMode);
  action("remove").onclick = removeSelected;
  action("undo").onclick = undoDeletion;
  action("in").onclick = ()=>zoomTo(board.view.z*1.25);
  action("out").onclick = ()=>zoomTo(board.view.z/1.25);
  action("reset").onclick = ()=>zoomTo(1);
  action("fit").onclick = ()=>fit();

  const palette = document.createElement("div");
  palette.className = "canvas-palette";
  palette.hidden = true;
  surface.append(palette);
  let placement;
  for (const [kind,label] of [["text","文本节点"],["draw","图片生成节点"],["image","导入图片"],["video","视频节点"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button quiet";
    button.textContent = label;
    button.onclick = ()=>{
      palette.hidden = true;
      if (kind === "draw") {addDrawing(placement);return;}
      if (kind === "image") {
        imagePlacement = placement;
        action("image").nextElementSibling.click();
        return;
      }
      const node = add(kind,{title:kind==="text"?"新文本":"视频生成"},placement);
      if (!node) return;
      render();
      persist();
      if (kind === "text") cards.get(node.id).querySelector("textarea").focus();
    };
    palette.append(button);
  }
  function showPalette(event) {
    if (boxMode) return;
    if (event.target.closest("[data-node],button,.canvas-bottom,.canvas-palette")) return;
    event.preventDefault();
    placement = coordinates(event.clientX,event.clientY);
    const rect = surface.getBoundingClientRect();
    palette.hidden = false;
    palette.style.left = clamp(event.clientX-rect.left,0,surface.clientWidth-palette.offsetWidth)+"px";
    palette.style.top = clamp(event.clientY-rect.top,0,surface.clientHeight-palette.offsetHeight)+"px";
    palette.firstElementChild.focus();
  }
  function linkAt(event) {
    if (event.target.closest("[data-node],button,.canvas-bottom,.canvas-palette,.canvas-map")) return null;
    const ctx = lines.getContext("2d");
    if (!ctx) return null;
    const rect = surface.getBoundingClientRect();
    ctx.save();
    ctx.setTransform(1,0,0,1,0,0);
    ctx.lineWidth = 14;
    try {
      for (let i=linkPaths.length-1;i>=0;i--) {
        const {link,path} = linkPaths[i];
        if (ctx.isPointInStroke(path,event.clientX-rect.left,event.clientY-rect.top)) return link;
      }
      return null;
    } finally { ctx.restore(); }
  }
  function removeLink(link) {
    const index = board.links.indexOf(link);
    if (index < 0) return;
    rememberDeletion([],[{link,index}]);
    board.links.splice(index,1);
    linking = false; linkFrom = null;
    updateSelection(); draw(); persist();
    showMessage("已删除连线，素材保留。");
  }
  surface.addEventListener("dblclick",event=>{
    if (boxMode) return;
    const link = linkAt(event);
    if (link) { event.preventDefault(); event.stopPropagation(); removeLink(link); }
    else showPalette(event);
  });
  surface.addEventListener("contextmenu",showPalette);
  page.addEventListener("pointerdown",event=>{ if (!palette.contains(event.target)) palette.hidden=true; });
  page.addEventListener("keydown",event=>{
    if (event.key === "Escape" && !palette.hidden) { palette.hidden = true; surface.focus(); }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "z" ||
        event.target.closest("input,textarea,select,dialog,[contenteditable]")) return;
    event.preventDefault();
    if (!event.repeat) undoDeletion();
  });

  surface.addEventListener("pointerdown",event=>{
    if (page.hidden || (event.button !== 0 && event.button !== 1) || event.target.closest("button,video,.canvas-status,.canvas-map")) return;
    if (event.button === 0 && boxMode) {
      if (boxDrag || drag) return;
      event.preventDefault();
      surface.focus({preventScroll:true});
      pickNode(null);
      boxDrag = {pointer:event.pointerId,x:event.clientX,y:event.clientY};
      surface.setPointerCapture(event.pointerId);
      drawBox(event);
      updateSelection();
      return;
    }
    if (event.button === 0 && linkAt(event)) return;
    const card = event.target.closest("[data-node]");
    if (event.button === 0 && event.target.closest("textarea") && !linking) return;
    const node = event.button === 0 && board.nodes.find(item=>item.id === card?.dataset.node);
    if (node) interact(node);
    else if (event.button === 0) { pickNode(null); updateSelection(); }
    if (linking || (node && !event.target.closest(".canvas-card-head"))) return;
    if (drag) return;
    event.preventDefault();
    surface.focus({preventScroll:true});
    const target = node || board.view;
    drag = {pointer:event.pointerId,node,target,startX:event.clientX,startY:event.clientY,x:target.x,y:target.y,moved:false};
    surface.setPointerCapture(event.pointerId);
    surface.classList.add("is-dragging");
  });
  surface.addEventListener("pointermove",event=>{
    if (boxDrag?.pointer === event.pointerId) { drawBox(event); return; }
    if (wireDrag?.pointer === event.pointerId) {
      wireDrag.moved ||= Math.hypot(event.clientX-wireDrag.x,event.clientY-wireDrag.y)>4;
      if (wireDrag.moved) { wireDrag.x = event.clientX; wireDrag.y = event.clientY; draw(); }
      return;
    }
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = event.clientX-drag.startX, dy = event.clientY-drag.startY;
    if (!drag.moved && Math.hypot(dx,dy)<3) return;
    drag.moved = true;
    const scale = drag.node ? board.view.z : 1;
    drag.target.x = drag.x + dx/scale;
    drag.target.y = drag.y + dy/scale;
    if (drag.node) setPosition(drag.node,cards.get(drag.node.id));
    draw();
  });
  window.addEventListener("pointerup",event=>{
    if (wireDrag?.pointer !== event.pointerId) return;
    const {from,moved} = wireDrag;
    wireDrag = null;
    if (!moved) return;
    const port = document.elementFromPoint(event.clientX,event.clientY)?.closest("[data-canvas-input]");
    const hitCard = document.elementFromPoint(event.clientX,event.clientY)?.closest("[data-node]");
    const node = board.nodes.find(item=>item.id === (port?.closest("[data-node]")?.dataset.node || hitCard?.dataset.node));
    const sourceNode = board.nodes.find(item=>item.id===from);
    if (node && (port || node.kind === "video")) connect(from,node,port?.dataset.canvasInput || (canConnect(sourceNode,"frame") ? "frame" : "prompt"));
    else {
      const hit = document.elementFromPoint(event.clientX,event.clientY);
      const source = board.nodes.find(item=>item.id===from);
      if (source && surface.contains(hit) && !hit.closest("[data-node],.canvas-bottom,button")) {
        videoFrom(source,coordinates(event.clientX,event.clientY));
      }
    }
    draw();
  });
  window.addEventListener("pointercancel",()=>{ if (wireDrag) { wireDrag = null; draw(); } });
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
    surface.addEventListener(type,event=>{
      if (boxDrag?.pointer === event.pointerId) finishBox(type === "pointerup" ? event : undefined);
      if (drag?.pointer === event.pointerId) stopDrag(true);
    });
  }
  surface.addEventListener("wheel",event=>{
    if (event.target.closest("textarea,.canvas-shot p") && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (boxDrag) return;
    const delta = event.deltaY * (event.deltaMode===1 ? 16 : 1);
    zoomTo(board.view.z*Math.exp(-delta*.0018),event.clientX,event.clientY);
  },{passive:false});
  surface.addEventListener("keydown",event=>{
    if (event.target.closest("textarea,button,video")) return;
    const node = board.nodes.find(item=>item.id === picked);
    const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (delta) {
      event.preventDefault();
      const target = node || board.view;
      const multiplier = node ? 12 : 35;
      target.x += delta[0]*multiplier;
      target.y += delta[1]*multiplier;
      if (node) setPosition(node,cards.get(node.id));
      draw();
      deferSave();
    } else if (event.key === "Delete" && (picked || boxPicked.size)) {
      event.preventDefault();
      removeSelected();
    } else if (event.key === "Enter" && linking) {
      const target = board.nodes.find(item=>item.id === event.target.closest("[data-node]")?.dataset.node) || node;
      if (!target) return;
      event.preventDefault();
      interact(target);
    } else if (event.key === "Escape" && (boxMode || boxPicked.size)) {
      pickNode(null);
      setBoxMode(false);
    } else if (event.key === "Escape" && linking) {
      linking = false; linkFrom = null; updateSelection();
    }
  });
  surface.addEventListener("dragover",event=>{
    if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }
  });
  surface.addEventListener("drop",event=>{
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    if (files.length) void importMedia(files,coordinates(event.clientX,event.clientY));
  });
  new ResizeObserver(draw).observe(surface);
})();
