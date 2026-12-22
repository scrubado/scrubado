"use strict";
const { randomUUID } = require('node:crypto');
const yauzl = require('yauzl');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { MAX_FILE, RecruitmentError } = require('./recruitmentValidation');
function storageConfig(env) {
  for (const key of ['R2_ENDPOINT','R2_BUCKET_NAME','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY']) if (!env[key]) throw new Error('Storage configuration missing');
  const u = new URL(env.R2_ENDPOINT);
  if (u.protocol!=='https:' || !u.hostname.endsWith('.r2.cloudflarestorage.com') || u.pathname!=='/' || u.search || u.hash || u.username || u.password) throw new Error('Invalid R2 account endpoint');
  return { endpoint:u.origin, bucket:env.R2_BUCKET_NAME };
}
function validateDocx(bytes) {
  return new Promise((resolve,reject)=>{
    yauzl.fromBuffer(bytes, { lazyEntries:true, strictFileNames:true, validateEntrySizes:true }, (err,zip)=>{
      if (err) return reject(new RecruitmentError(400,'The DOCX file is invalid.'));
      const names = new Set(); let count=0, total=0, settled=false;
      function stop(error) { if(settled)return; settled=true; zip.close(); error?reject(error):resolve(); }
      zip.on('error',()=>stop(new RecruitmentError(400,'The DOCX file is invalid.')));
      zip.on('entry',entry=>{
        count++; total+=entry.uncompressedSize;
        if(count>1000 || total>50*1024*1024 || names.has(entry.fileName) || (entry.generalPurposeBitFlag & 1) || /vbaProject|embeddings\//i.test(entry.fileName)) return stop(new RecruitmentError(400,'This DOCX contains unsupported content. Use a PDF or enter work history instead.'));
        names.add(entry.fileName); zip.readEntry();
      });
      zip.on('end',()=>stop(['[Content_Types].xml','word/document.xml','_rels/.rels'].every(n=>names.has(n)) ? null : new RecruitmentError(400,'Choose a valid DOCX document.')));
      zip.readEntry();
    });
  });
}
async function validateBytes(bytes,type) {
  let valid=false;
  if(type==='image/jpeg')valid=bytes.length>=4 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if(type==='image/png')valid=bytes.length>=24 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.toString('ascii',12,16)==='IHDR';
  if(type==='image/webp')valid=bytes.length>=16 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP';
  if(type==='application/pdf')valid=bytes.toString('ascii',0,5)==='%PDF-';
  if(type==='application/vnd.openxmlformats-officedocument.wordprocessingml.document') { await validateDocx(bytes); valid=true; }
  if(!valid)throw new RecruitmentError(400,'The uploaded content does not match its file type.');
}
function createStorage(env=process.env, options={}) {
  const config=storageConfig(env);
  const s3=options.client || new S3Client({ region:'auto', endpoint:config.endpoint,
    credentials:{accessKeyId:env.R2_ACCESS_KEY_ID, secretAccessKey:env.R2_SECRET_ACCESS_KEY},
    requestChecksumCalculation:'WHEN_REQUIRED', responseChecksumValidation:'WHEN_REQUIRED', maxAttempts:2 });
  const send=command=>s3.send(command,{abortSignal:AbortSignal.timeout(15000)});
  return {
    async signUpload(key,type,size) {
      return (options.presign || getSignedUrl)(s3,new PutObjectCommand({Bucket:config.bucket,Key:key,ContentType:type,ContentLength:size}),
        { expiresIn:300, signableHeaders:new Set(['content-type','content-length']) });
    },
    async finalize(file) {
      const object=await send(new GetObjectCommand({Bucket:config.bucket,Key:file.object_key}));
      if(object.ContentLength!==file.size_bytes || object.ContentLength>MAX_FILE) {
        object.Body?.destroy(); throw new RecruitmentError(400,'Upload size does not match. Select the file again.');
      }
      const chunks=[]; let size=0;
      for await(const chunk of object.Body) {
        size+=chunk.length;
        if(size>MAX_FILE) { object.Body.destroy(); throw new RecruitmentError(400,'File exceeds 5 MB.'); }
        chunks.push(chunk);
      }
      const bytes=Buffer.concat(chunks);
      if(bytes.length!==file.size_bytes)throw new RecruitmentError(400,'Upload is incomplete.');
      await validateBytes(bytes,file.content_type);
      // Copy validated bytes to a fresh key that has never had a public PUT capability.
      // Replaying the staging URL cannot modify an accepted attachment.
      const finalKey=`applications/${file.application_id}/files/${randomUUID()}`;
      await send(new PutObjectCommand({Bucket:config.bucket,Key:finalKey,Body:bytes,ContentType:file.content_type,
        ContentDisposition:'attachment',CacheControl:'private, no-store'}));
      return finalKey;
    },
    async remove(key) { await send(new DeleteObjectCommand({Bucket:config.bucket,Key:key})); },
    async download(key) { return (options.presign || getSignedUrl)(s3,new GetObjectCommand({Bucket:config.bucket,Key:key}),{expiresIn:60}); },
    destroy() { s3.destroy(); }
  };
}
module.exports={createStorage,storageConfig,validateBytes};
