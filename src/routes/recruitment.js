"use strict";
const express=require('express');
const { rateLimit }=require('express-rate-limit');
const { RecruitmentError,UUID }=require('../services/recruitmentValidation');
function createRecruitmentRouter({service,hiring,authenticateAdmin,env=process.env}) {
  const router=express.Router();
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');next();});
  const wrap=fn=>async(req,res,next)=>{try{await fn(req,res,next);}catch(error){next(error);}};
  router.get('/config',wrap(async(req,res)=>{
    try {await service.ready();res.json({enabled:true});}
    catch {res.json({enabled:false});}
  }));
  // Explicit flag is checked for every route; saving configuration alone never opens recruitment.
  router.use((req,res,next)=>{
    if(env.ENABLE_RECRUITMENT!=='true')return res.status(503).json({error:'Applications are not open yet.'});
    if(!['GET','HEAD'].includes(req.method)) {
      let origin;
      try {origin=new URL(env.RECRUITMENT_APP_ORIGIN).origin;}catch{return res.status(503).json({error:'Applications are not open yet.'});}
      if(req.get('origin')!==origin)return res.status(403).json({error:'Use the application page to continue.'});
    }
    next();
  });
  const limited=rateLimit({windowMs:15*60*1000,limit:60,standardHeaders:'draft-7',legacyHeaders:false,
    message:{error:'Too many requests. Please try again later.'}});
  router.post('/start',limited,wrap(async(req,res)=>res.status(202).json(await service.begin(req.body))));
  router.post('/verify',limited,wrap(async(req,res)=>res.json(await service.verify(req.body))));
  router.get('/admin/applications',authenticateAdmin,wrap(async(req,res)=>res.json(await service.list(Number(req.query.page||1)))));
  router.get('/admin/applications/:id',authenticateAdmin,wrap(async(req,res)=>{
    if(!UUID.test(req.params.id))throw new RecruitmentError(400,'Invalid application identifier.');
    const result=await service.read(req.params.id);
    if(result.application.status!=='submitted')throw new RecruitmentError(404,'Submitted application not found.');
    res.json(result);
  }));
  router.get('/admin/applications/:id/hiring',authenticateAdmin,wrap(async(req,res)=>{
    if(!hiring) return res.json({enabled:false});
    res.json(await hiring.read(req.params.id,req.query.before));
  }));
  router.put('/admin/applications/:id/hiring',authenticateAdmin,limited,wrap(async(req,res)=>{
    if(!hiring) throw new RecruitmentError(503,'Hiring updates are not enabled.');
    res.json(await hiring.update(req.params.id,req.admin?.id,req.body));
  }));
  router.get('/admin/applications/:id/files/:fileId',authenticateAdmin,wrap(async(req,res)=>res.json(await service.download(req.params.id,req.params.fileId))));
  router.use(wrap(async(req,res,next)=>{req.applicationId=await service.authenticate(req.get('authorization'));next();}));
  router.get('/me',wrap(async(req,res)=>res.json(await service.read(req.applicationId))));
  router.put('/me',wrap(async(req,res)=>res.json(await service.save(req.applicationId,req.body))));
  router.post('/files',limited,wrap(async(req,res)=>res.json(await service.signUpload(req.applicationId,req.body))));
  router.post('/files/:id/complete',limited,wrap(async(req,res)=>res.json(await service.complete(req.applicationId,req.params.id))));
  router.post('/submit',wrap(async(req,res)=>res.json(await service.submit(req.applicationId,req.body))));
  router.use((error,req,res,next)=>{
    if(res.headersSent)return next(error);
    if(error instanceof RecruitmentError)return res.status(error.status).json({error:error.message});
    console.error('Recruitment request failed:',error.code||error.name||'Error');
    res.status(503).json({error:'The application service is temporarily unavailable. Your saved draft remains available. Please try again.'});
  });
  return router;
}
module.exports={createRecruitmentRouter};
