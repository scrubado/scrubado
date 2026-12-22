"use strict";
require('dotenv').config();
const {S3Client,ListObjectsV2Command,DeleteObjectCommand}=require('@aws-sdk/client-s3');
const pool=require('../src/db');
const {storageConfig}=require('../src/services/recruitmentStorage');
const apply=process.argv.includes('--apply');
async function main(){
  const config=storageConfig(process.env);
  const client=new S3Client({region:'auto',endpoint:config.endpoint,
    credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY},maxAttempts:2});
  let cursor, candidates=0,removed=0;
  const cutoff=Date.now()-48*60*60*1000;
  try{
    do{
      const page=await client.send(new ListObjectsV2Command({Bucket:config.bucket,Prefix:'applications/',ContinuationToken:cursor,MaxKeys:100}),{abortSignal:AbortSignal.timeout(15000)});
      for(const object of page.Contents||[]){
        if(!object.Key||!object.LastModified||new Date(object.LastModified).getTime()>=cutoff)continue;
        const found=await pool.query('SELECT id FROM public.cleaner_application_files WHERE object_key=$1',[object.Key]);
        if(found.rows.length)continue;
        candidates++;
        if(apply){await client.send(new DeleteObjectCommand({Bucket:config.bucket,Key:object.Key}),{abortSignal:AbortSignal.timeout(15000)});removed++;}
      }
      cursor=page.IsTruncated?page.NextContinuationToken:undefined;
    }while(cursor);
    console.log(`Old unreferenced recruitment objects: ${candidates}. Deleted: ${removed}.`);
    if(!apply)console.log('Dry run only. Add --apply to delete only these unreferenced objects older than 48 hours.');
  }finally{client.destroy();}
}
main().catch(error=>{console.error('Cleanup failed:',error.code||error.name);process.exitCode=1;}).finally(()=>pool.end());
