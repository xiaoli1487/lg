const {createHmac, randomInt, timingSafeEqual} = require("node:crypto");
const {Readable} = require("node:stream");
const {pipeline} = require("node:stream/promises");
const workflow = require("./lightcc-h3-workflow.json");

const sizes = {
  "480P":{"16:9":[864,486],"9:16":[486,864],"1:1":[480,480]},
  "720P":{"16:9":[1280,720],"9:16":[720,1280],"1:1":[720,720]},
  "1080P":{"16:9":[1920,1080],"9:16":[1080,1920],"1:1":[1080,1080]}
};
const model = {
  id:"h3",name:"MiniMax H3 · 管理员试用",min:2,max:15,promptLimit:4000,
  price:{"480P":[0],"720P":[0],"1080P":[0]},nativeAudio:true,
  aspectRatios:["16:9","9:16","1:1"],maxDuration:{"480P":15,"720P":15,"1080P":15},sizes
};

function resize(image,width,height) {
  return {class_type:"ImageScale",inputs:{image,width,height,upscale_method:"lanczos",crop:"center"}};
}

function makeGraph(prompt,duration,resolution,aspectRatio,filename,requestId) {
  const [width,height] = sizes[resolution][aspectRatio];
  const modelWidth = Math.round(width/32)*32;
  const modelHeight = Math.round(height/32)*32;
  const graph = structuredClone(workflow);
  delete graph["115"];
  graph["200"] = {class_type:"LoadImage",inputs:{image:filename}};
  graph["201"] = resize(["200",0],modelWidth,modelHeight);
  graph["202"] = resize(["105:10",0],width,height);
  Object.assign(graph["105:104"].inputs,{prompt,first_frame:["201",0],width:modelWidth,height:modelHeight});
  graph["105:91"].inputs.images = ["202",0];
  graph["105:111"].inputs.value = duration;
  graph["105:15"].inputs.noise_seed = randomInt(2**46);
  graph["92"].inputs.filename_prefix = "video/manju-"+requestId;
  return graph;
}
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const imagePattern = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const maxImageBytes = 10 * 1024 * 1024;

function createLightCC(endpoint, secret, request = fetch) {
  const base = new URL(endpoint);
  if (base.protocol !== "https:" || base.username || base.password || base.port ||
      !/^[a-z0-9]+\.swiftlink[0-9]+\.lightcc\.cloud$/.test(base.hostname)) {
    throw Error("Invalid LightCC endpoint");
  }
  const submissions = new Map();
  let starting = false;
  const sign = (uid,id) => createHmac("sha256",secret).update("manju-h3:"+uid+":"+id).digest();
  const call = (path,options) => request(new URL(path,base),{
    ...options,redirect:"error",signal:AbortSignal.timeout(25000)
  });
  async function json(path,options) {
    const response=await call(path,options);
    if (!response.ok) throw Object.assign(Error("LightCC request failed"),{upstreamStatus:response.status});
    return response.json();
  }

  async function check() {
    const info=await json("/object_info/MiniMaxH3ImageToVideo");
    return Boolean(info.MiniMaxH3ImageToVideo?.input?.optional?.first_frame);
  }

  async function handle(data,res,reply,uid) {
    if (data.action === "create") {
      const {requestId,image,prompt,duration,resolution,references,audio,aspectRatio = "16:9"} = data;
      const validSize = typeof resolution === "string" && Object.hasOwn(sizes,resolution) &&
        typeof aspectRatio === "string" && Object.hasOwn(sizes[resolution],aspectRatio);
      const match = typeof image === "string" && imagePattern.exec(image);
      if (typeof requestId !== "string" || !uuid.test(requestId) || !match ||
          Buffer.byteLength(match[2],"base64")>maxImageBytes || typeof prompt!=="string" || !prompt.trim() ||
          Array.from(prompt).length>model.promptLimit || !validSize || audio!==false ||
          !Number.isInteger(duration) || duration<model.min || duration>model.maxDuration[resolution] ||
          (references !== undefined && (!Array.isArray(references) || references.length))) {
        return reply(400,{error:"请检查 H3 的首帧、提示词、画面比例或时长。请按所选分辨率支持的时长提交。"});
      }

      const now = Date.now();
      for (const [key,entry] of submissions) {
        if (now-entry.at > 3600000) submissions.delete(key);
      }
      const previous = submissions.get(requestId);
      if (previous?.job) return reply(202,{job:previous.job});
      if (previous) return reply(503,{error:"LightCC 尚未确认上次提交，请先检查实例队列。"});
      if (starting) return reply(429,{error:"H3 正在接收任务，请稍后再试。"});
      starting = true;
      try {
        const queue = await json("/prompt");
        if (queue.exec_info?.queue_remaining !== 0) return reply(429,{error:"LightCC 正在处理任务，请稍后再提交。"});
        const imageData = new FormData();
        const ext = match[1] === "jpeg" ? "jpg" : match[1];
        imageData.append("image",new Blob([Buffer.from(match[2],"base64")],{type:"image/"+match[1]}),"manju-"+requestId+"."+ext);
        const uploaded = await json("/upload/image",{method:"POST",body:imageData});
        if (!/^[\w.-]+$/.test(uploaded.name || "") || uploaded.subfolder) throw Error("Unexpected uploaded image name");
        const graph = makeGraph(prompt,duration,resolution,aspectRatio,uploaded.name,requestId);
        submissions.set(requestId,{at:now});
        let accepted;
        try {
          accepted = await json("/prompt",{method:"POST",headers:{"content-type":"application/json"},
            body:JSON.stringify({prompt:graph,client_id:requestId})});
        } catch (error) {
          if (error.upstreamStatus && error.upstreamStatus < 500) {
            submissions.delete(requestId);
            return reply(422,{error:"LightCC 拒绝了任务，请检查实例内的 H3 模型和工作流。"});
          }
          return reply(503,{error:"LightCC 未确认提交。请先在实例队列检查，避免重复使用算力。"});
        }
        if (!uuid.test(accepted.prompt_id || "")) throw Error("Missing LightCC job ID");
        const job = "h3."+accepted.prompt_id+"."+sign(uid,accepted.prompt_id).toString("hex");
        submissions.set(requestId,{at:now,job});
        return reply(202,{job});
      } finally { starting = false; }
    }

    if (!["status","download"].includes(data.action)) return reply(400,{error:"不支持此操作。"});
    const token = typeof data.job==="string" && /^h3\.([\da-f-]{36})\.([\da-f]{64})$/i.exec(data.job);
    if (!token || !uuid.test(token[1]) || !timingSafeEqual(sign(uid,token[1]),Buffer.from(token[2],"hex"))) {
      return reply(404,{error:"H3 任务不存在。"});
    }
    const id = token[1];
    const result = (await json("/history/"+id))[id];
    if (!result) return reply(200,{state:"pending"});
    const video = Object.values(result.outputs?.["92"] || {}).filter(Array.isArray).flat().find(item=>
      item?.type === "output" && /^manju-[\da-f-]+_\d+_?\.mp4$/i.test(item.filename) && item.subfolder === "video");
    if (!video) return reply(200,{state:"failed"});
    if (data.action === "status") return reply(200,{state:"ready"});
    const query = new URLSearchParams({filename:video.filename,subfolder:video.subfolder,type:video.type});
    const response=await call("/view?"+query);
    if (response.status === 404) return reply(200,{state:"expired"});
    if (!response.ok || !response.body || !/^(video\/mp4|application\/octet-stream)\b/i.test(response.headers.get("content-type") || "")) {
      return reply(502,{error:"暂时无法取回 H3 视频，请继续查询。"});
    }
    res.writeHead(200,{"content-type":"video/mp4","cache-control":"no-store","x-content-type-options":"nosniff"});
    await pipeline(Readable.fromWeb(response.body),res);
  }

  return {handle,check};
}
module.exports = {createLightCC,model};
