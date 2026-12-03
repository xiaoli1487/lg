const {randomUUID} = require("node:crypto");
const {Readable} = require("node:stream");
const {pipeline} = require("node:stream/promises");

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const imageData = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const bucket = "manju-manual-videos";
const maxVideo = 40*1024*1024;
const maxDelivery = 500*1024*1024;
const deliveryChunk = 16*1024*1024;
const fields = "id,title,state,created_at";
const upscaleResolutions = new Set(["1080P","2K","4K"]);

function createManualVideo(url, secret, administrator, request = fetch) {
  const authorization = secret.startsWith("sb_secret_") ? {} : {Authorization:"Bearer "+secret};
  const call = (path,options={}) => request(url+path,{...options,
    headers:{apikey:secret,...authorization,...options.headers},
    redirect:"error",signal:AbortSignal.timeout(path.startsWith("/storage/") ? 120000 : 30000)
  });
  const table = "/rest/v1/manju_manual_videos";
  const storage = "/storage/v1/object";
  const json = {"Content-Type":"application/json"};
  const error = (status,message) => Object.assign(Error(message),{status});
  async function read(req,limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size>limit) {
        req.resume?.();
        throw error(413,"文件或素材超过大小限制。");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function rows(query,options) {
    const response = await call(table+"?"+new URLSearchParams(query),options);
    if (!response.ok) throw error(502,"人工视频服务暂不可用，请稍后重试。");
    return response.json();
  }

  async function change(id,patch,extra={}) {
    const [row] = await rows({id:"eq."+id,state:"eq.pending",select:fields+",source_path:inputs->>sourcePath,delivery:inputs->deliveryUpload",...extra},{
      method:"PATCH",headers:{...json,Prefer:"return=representation"},body:JSON.stringify({...patch,finished_at:new Date().toISOString()})
    });
    return row;
  }

  async function readMp4(req, label) {
    const size = Number(req.headers["content-length"]);
    if (!Number.isFinite(size) || size < 12 || size > maxVideo || req.headers["content-type"] !== "video/mp4") {
      throw error(400,"请选择 40 MB 以内的 MP4 " + label + "。");
    }
    const video = await read(req,maxVideo);
    if (video.length !== size || video.toString("ascii",4,8) !== "ftyp") {
      throw error(400,"文件不是可识别的 MP4，请重新导出。");
    }
    return video;
  }

  async function removeFile(path) {
    if (path) await call(storage+"/"+bucket,{method:"DELETE",headers:json,body:JSON.stringify({prefixes:[path]})}).catch(()=>{});
  }

  const deliveryFilter = upload => ({"inputs->deliveryUpload->>id":upload ? "eq."+upload.id : "is.null"});
  const validDelivery = value => uuid.test(value?.id || "") && Number.isSafeInteger(value.size) &&
    value.size > maxVideo && value.size <= maxDelivery;
  const folder = (id,upload) => id+"/delivery-"+upload.id;
  const partPath = (id,upload,part) => folder(id,upload)+"/"+part+".mp4";
  const partCount = upload => Math.ceil(upload.size/deliveryChunk);
  const partSize = (upload,part) => Math.min(deliveryChunk,upload.size-part*deliveryChunk);
  const manifestPath = (id,upload) => "parts/"+id+"/"+upload.id+"/"+upload.size;

  async function listParts(id,upload) {
    const response = await call(storage+"/list/"+bucket,{method:"POST",headers:json,
      body:JSON.stringify({prefix:folder(id,upload),limit:100})});
    if (!response.ok) throw error(502,"无法核对上传进度，请重试。");
    const objects = new Map((await response.json()).map(object=>[object.name,object.metadata?.size]));
    return Array.from({length:partCount(upload)},(_,part)=>part)
      .filter(part=>Number(objects.get(part+".mp4"))===partSize(upload,part));
  }

  async function removeParts(id,upload) {
    if (!validDelivery(upload)) return;
    const prefixes = Array.from({length:partCount(upload)},(_,part)=>partPath(id,upload,part));
    await call(storage+"/"+bucket,{method:"DELETE",headers:json,body:JSON.stringify({prefixes})}).catch(()=>{});
  }

  async function deliveryJob(id, includeInputs = false) {
    const details = includeInputs ? "inputs" : "delivery:inputs->deliveryUpload";
    const [job] = await rows({id:"eq."+id,select:"state,output_path,"+details});
    return job;
  }

  async function beginDelivery(id,upload,reply) {
    if (!validDelivery(upload)) return reply(400,{error:"请选择 500 MB 以内的 MP4 成片。"});
    const job = await deliveryJob(id,true);
    if (job?.state === "ready" && job.output_path === manifestPath(id,upload)) return reply(200,{state:"ready"});
    if (job?.state !== "pending") return reply(409,{error:"任务已处理，请刷新列表。"});
    const previous = job.inputs.deliveryUpload;
    if (previous?.id === upload.id) {
      if (previous.size !== upload.size) return reply(409,{error:"上传文件已变更，请重新选择。"});
      return reply(200,{chunkSize:deliveryChunk,uploaded:await listParts(id,upload)});
    }
    const [changed] = await rows({id:"eq."+id,state:"eq.pending",...deliveryFilter(previous),select:"id"},{
      method:"PATCH",headers:{...json,Prefer:"return=representation"},
      body:JSON.stringify({inputs:{...job.inputs,deliveryUpload:upload}})
    });
    if (!changed) return reply(409,{error:"上传状态已改变，请重试。"});
    await removeParts(id,previous);
    return reply(200,{chunkSize:deliveryChunk,uploaded:[]});
  }

  async function uploadPart(req,reply,id,route) {
    const partParam = route.searchParams.get("part");
    const part = Number(partParam);
    const uploadId = route.searchParams.get("upload");
    const job = await deliveryJob(id);
    const upload = job?.delivery;
    if (job?.state !== "pending" || !validDelivery(upload) || upload.id !== uploadId) {
      req.resume?.();
      return reply(409,{error:"上传已结束或已更换文件，请重试。"});
    }
    if (!/^\d+$/.test(partParam || "") || !Number.isInteger(part) || part >= partCount(upload) ||
        Number(req.headers["content-length"]) !== partSize(upload,part) || req.headers["content-type"] !== "video/mp4") {
      return reply(400,{error:"上传数据不完整，请重试。"});
    }
    const video = await read(req,deliveryChunk);
    if (video.length !== partSize(upload,part) || (part === 0 && video.toString("ascii",4,8) !== "ftyp")) {
      return reply(400,{error:"文件不是完整的 MP4，请重新导出。"});
    }
    const path = partPath(id,upload,part);
    const result = await call(storage+"/"+bucket+"/"+path,{method:"POST",headers:{"Content-Type":"video/mp4"},body:video});
    if (!result.ok && !(await listParts(id,upload)).includes(part)) throw error(502,"这一段上传失败，请重试。");
    const last = await deliveryJob(id);
    if ((last?.state !== "pending" || last.delivery?.id !== upload.id) &&
        last?.output_path !== manifestPath(id,upload)) {
      await removeFile(path);
      return reply(409,{error:"上传已结束或已更换文件，请重试。"});
    }
    return reply(200,{part});
  }

  async function finishDelivery(id,uploadId,reply) {
    const job = await deliveryJob(id);
    const upload = job?.delivery;
    if (!validDelivery(upload) || upload.id !== uploadId) return reply(409,{error:"上传文件已更换，请重试。"});
    const path = manifestPath(id,upload);
    if (job.state === "ready" && job.output_path === path) return reply(200,{state:"ready"});
    if (job.state !== "pending") return reply(409,{error:"任务已处理，请刷新列表。"});
    if ((await listParts(id,upload)).length !== partCount(upload)) {
      return reply(409,{error:"成片还未传完，请重试上传。"});
    }
    const delivered = await change(id,{state:"ready",output_path:path},deliveryFilter(upload));
    if (!delivered && (await deliveryJob(id))?.output_path !== path) return reply(409,{error:"任务已处理，请刷新列表。"});
    if (delivered) await removeFile(delivered.source_path);
    return reply(200,{state:"ready"});
  }

  async function streamVideo(res,path) {
    const parts = /^parts\/([0-9a-f-]+)\/([0-9a-f-]+)\/(\d+)$/i.exec(path);
    const upload = parts && {id:parts[2],size:Number(parts[3])};
    if (parts && uuid.test(parts[1]) && validDelivery(upload)) {
      const first = await call(storage+"/authenticated/"+bucket+"/"+partPath(parts[1],upload,0));
      if (!first.ok || !first.body) throw error(502,"视频暂时无法读取，请重试。");
      async function* content() {
        for (let part=0; part<partCount(upload); part++) {
          const response = part === 0 ? first : await call(storage+"/authenticated/"+bucket+"/"+partPath(parts[1],upload,part));
          if (!response.ok || !response.body) throw error(502,"视频暂时无法读取，请重试。");
          yield* Readable.fromWeb(response.body);
        }
      }
      res.writeHead(200,{"content-type":"video/mp4","content-length":upload.size,"cache-control":"private, no-store","x-content-type-options":"nosniff"});
      await pipeline(Readable.from(content()),res);
      return;
    }
    const output = await call(storage+"/authenticated/"+bucket+"/"+path);
    if (!output.ok || !output.body) throw error(502,"视频暂时无法读取，请重试。");
    res.writeHead(200,{"content-type":"video/mp4","cache-control":"private, no-store","x-content-type-options":"nosniff"});
    await pipeline(Readable.fromWeb(output.body),res);
  }

  async function submitUpscale(req,reply,uid,route) {
    const id = route.searchParams.get("id");
    const resolution = route.searchParams.get("resolution");
    const name = (route.searchParams.get("name") || "").trim().slice(0,140);
    if (!uuid.test(id || "") || !upscaleResolutions.has(resolution) || !name) {
      return reply(400,{error:"请选择原视频和有效的目标分辨率。"});
    }
    const filter = {id:"eq."+id,owner_id:"eq."+uid,"inputs->>type":"eq.upscale",select:"id,source_path:inputs->>sourcePath"};
    const accepted = ()=>reply(202,{job:"manual."+id});
    const [existing] = await rows(filter);
    if (existing) { req.resume?.(); return accepted(); }
    const [pending] = await rows({owner_id:"eq."+uid,state:"eq.pending",select:"id",limit:"1"});
    if (pending) { req.resume?.(); return reply(409,{error:"已有一单人工视频正在处理，请等这一单完成。"}); }
    const video = await readMp4(req,"原视频");
    const path = id+"/source-"+randomUUID()+".mp4";
    const uploaded = await call(storage+"/"+bucket+"/"+path,{method:"POST",headers:{"Content-Type":"video/mp4"},body:video});
    if (!uploaded.ok) throw error(502,"原视频上传失败，请重试。");
    const title = "超分至 "+resolution+" · "+name;
    const job = {id,owner_id:uid,title,inputs:{type:"upscale",sourcePath:path,settings:{resolution}}};
    // If the insert response is lost, look up the request before removing its source.
    const response = await call(table,{method:"POST",headers:json,body:JSON.stringify(job)}).catch(()=>null);
    if (response?.ok) return accepted();
    const [found] = await rows(filter);
    if (found?.source_path !== path) await removeFile(path);
    if (found) return accepted();
    if (response?.status === 409) return reply(409,{error:"已有一单人工视频正在处理，请等这一单完成。"});
    throw error(502,"超分任务提交失败，请重试。");
  }

  async function upload(req,reply,id) {
    const [job] = await rows({id:"eq."+id,select:"state"});
    if (job?.state === "ready") return reply(200,{state:"ready"});
    if (job?.state !== "pending") return reply(409,{error:"任务已结束或不存在。"});
    const video = await readMp4(req,"成片");
    const path = id+"/"+randomUUID()+".mp4";
    const response = await call(storage+"/"+bucket+"/"+path,{method:"POST",headers:{"Content-Type":"video/mp4"},body:video});
    if (!response.ok) throw error(502,"成片上传失败，请重试。");
    const delivered = await change(id,{state:"ready",output_path:path});
    if (!delivered) {
      await removeFile(path);
      const [latest] = await rows({id:"eq."+id,select:"state"});
      return latest?.state === "ready" ? reply(200,{state:"ready"}) : reply(409,{error:"任务已被处理，请刷新列表。"});
    }
    await removeFile(delivered.source_path);
    await removeParts(id,delivered.delivery);
    return reply(200,{state:"ready"});
  }

  async function handle(req,res,reply,uid,route) {
    const admin = uid === administrator;
    if (route.pathname === "/manual-video/upscale") return submitUpscale(req,reply,uid,route);
    if (route.pathname === "/manual-video/upload") {
      const id = route.searchParams.get("id");
      if (!admin) return reply(403,{error:"仅管理员可以交付成片。"});
      if (!uuid.test(id || "")) return reply(400,{error:"任务编号无效。"});
      return route.searchParams.has("part") ? uploadPart(req,reply,id,route) : upload(req,reply,id);
    }
    let data;
    try { data = JSON.parse((await read(req,12*1024*1024)).toString("utf8")); }
    catch (cause) { if (cause.status) throw cause; return reply(400,{error:"任务参数无效。"}); }
    const {action,id} = data || {};
    if (action === "access") return reply(200,{admin});
    if (action === "list-upscale") {
      const jobs = await rows({owner_id:"eq."+uid,"inputs->>type":"eq.upscale",select:fields,order:"created_at.desc",limit:"30"});
      return reply(200,{jobs});
    }
    if (action === "list" && admin) {
      const jobs = await rows({state:"eq.pending",select:fields,order:"created_at.asc",limit:"50"});
      return reply(200,{jobs});
    }
    if (!uuid.test(id || "")) return reply(400,{error:"任务编号无效。"});
    const filter = {id:"eq."+id,owner_id:"eq."+uid};
    if (action === "upscale-source") {
      if (!admin) return reply(403,{error:"仅管理员可以下载待处理的原视频。"});
      const [job] = await rows({id:"eq."+id,state:"eq.pending","inputs->>type":"eq.upscale",select:"source_path:inputs->>sourcePath"});
      if (!job?.source_path) return reply(404,{error:"原视频不存在或任务已处理。"});
      return streamVideo(res,job.source_path);
    }
    if (action === "submit") {
      const {title,prompt,image="",references=[],settings} = data;
      if (typeof title !== "string" || !title.trim() || title.length>160 ||
          typeof prompt !== "string" || !prompt.trim() || prompt.length>24000 ||
          (image!=="" && (typeof image!=="string" || !imageData.test(image))) ||
          !Array.isArray(references) || references.length>5 ||
          !references.every(value=>typeof value==="string" && imageData.test(value))) {
        return reply(400,{error:"请提供提示词，并检查首帧和参考图格式。"});
      }
      const response = await call(table,{method:"POST",headers:json,body:JSON.stringify({id,owner_id:uid,title:title.trim(),
        inputs:{prompt,image,references,settings:{
          model:String(settings?.model || "").slice(0,50),resolution:String(settings?.resolution || "").slice(0,12),
          duration:Number.isInteger(settings?.duration) ? settings.duration : null,audio:settings?.audio===true
        }}})});
      if (response.status === 409) {
        const [existing] = await rows({...filter,select:"id"});
        if (existing) return reply(202,{job:"manual."+existing.id});
        return reply(409,{error:"你的账号已有一单人工视频正在处理。"});
      }
      if (!response.ok) throw error(502,"人工任务提交失败，请稍后重试。");
      return reply(202,{job:"manual."+id});
    }
    if (["begin-delivery","finish-delivery"].includes(action)) {
      if (!admin) return reply(403,{error:"仅管理员可以交付成片。"});
      return action === "begin-delivery" ? beginDelivery(id,{id:data.uploadId,size:data.size},reply) : finishDelivery(id,data.uploadId,reply);
    }
    if (["detail","fail"].includes(action)) {
      if (!admin) return reply(403,{error:"仅管理员可以查看或处理该任务。"});
      if (action === "fail") {
        const done = await change(id,{state:"failed"});
        if (done) {
          await removeFile(done.source_path);
          await removeParts(id,done.delivery);
        }
        return done ? reply(200,{state:done.state}) : reply(409,{error:"任务已处理，请刷新列表。"});
      }
      const [job] = await rows({id:"eq."+id,select:fields+",inputs"});
      return job ? reply(200,{job}) : reply(404,{error:"找不到这条任务。"});
    }
    if (!["status","download"].includes(action)) return reply(400,{error:"不支持此操作。"});
    const [job] = await rows({...filter,select:"state,output_path"});
    if (!job) return reply(404,{error:"找不到你的任务，请检查登录账号。"});
    if (action === "status" || job.state !== "ready") return reply(200,{state:job.state});
    return streamVideo(res,job.output_path);
  }
  return {handle};
}

module.exports = {createManualVideo};
