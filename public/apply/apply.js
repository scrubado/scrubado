"use strict";
(() => {
  const $=id=>document.getElementById(id);
  const form=$('cleanerApplication');
  const status=$('formStatus'), accessStatus=$('accessStatus');
  const groups=['service_areas','available_days','specialties'];
  const agreements=['trial_acknowledged','age_confirmed','individual_cleaner','screening_acknowledged','information_certified','recruitment_consent'];
  let token=null, application=null, files=[], enabled=false, busy=false, dirty=false, previewUrl=null;
  const fragment=new URLSearchParams(location.hash.slice(1));
  let verificationToken=fragment.get('verify');
  if(verificationToken)history.replaceState(null,'',location.pathname+location.search);
  $('currentYear').textContent=new Date().getFullYear();
  const logo=document.querySelector('.brand-img');
  function fallback(){logo.style.display='none';document.querySelector('.brand-word').style.display='inline';}
  logo.addEventListener('error',fallback);
  if(logo.complete && !logo.naturalWidth)fallback();
  function controls() {
    const editable=enabled && token && application?.status==='draft' && !busy;
    form.querySelectorAll('fieldset').forEach(el=>{el.disabled=!editable;});
    $('submitButton').disabled=!editable; $('saveDraft').disabled=!editable;
    $('requestLink').disabled=!enabled||busy;
    $('verifyLink').disabled=!enabled||busy;
    $('applicationSignout').disabled=busy;
    $('applicationAccess').hidden=!!token||!!verificationToken;
    $('verifyLink').hidden=!verificationToken||!!token;
    $('applicationSignout').hidden=!token;
    $('email').readOnly=true;
    $('headshot').required=!files.some(f=>f.kind==='headshot'&&f.state==='ready');
    $('workHistory').required=!files.some(f=>f.kind==='resume'&&f.state==='ready')&&!$('resume').files.length;
  }
  async function api(path,method='GET',body,authorized=true) {
    const headers={Accept:'application/json'};
    if(body!==undefined)headers['Content-Type']='application/json';
    if(authorized&&token)headers.Authorization=`Bearer ${token}`;
    const response=await fetch(`/api/recruitment${path}`,{method,headers,credentials:'omit',cache:'no-store',
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(45000)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok){
      if(response.status===401){token=null;controls();}
      throw new Error(data.error||'Request failed. Please try again.');
    }
    return data;
  }
  async function action(fn,target=status) {
    if(busy)return;
    busy=true;controls();
    try{await fn();}catch(error){target.textContent=error.name==='TimeoutError'?'The request timed out. Your saved draft remains available. Reload or request a new link to check its status.':error.message;}
    finally{busy=false;controls();}
  }
  function renderFiles() {
    for(const kind of ['headshot','resume']){
      let label=$(`${kind}Saved`);
      if(!label){label=document.createElement('span');label.id=`${kind}Saved`;label.className='saved-upload';$(kind).after(label);}
      const file=files.find(f=>f.kind===kind);
      label.textContent=file?`${file.original_name} — ${file.state==='ready'?'saved': 'upload incomplete; select the file again'}`:'';
    }
  }
  function fill(data) {
    for(const element of form.elements){
      if(!element.name||element.type==='file')continue;
      if(element.name==='email'){element.value=application.email;continue;}
      if(groups.includes(element.name))element.checked=(data[element.name]||[]).includes(element.value);
      else if(element.type==='checkbox')element.checked=data[element.name]===true;
      else element.value=data[element.name]||'';
    }
  }
  function collect() {
    const data={};
    for(const name of groups)data[name]=[];
    for(const element of form.elements){
      if(!element.name||element.type==='file'||element.name==='email')continue;
      if(groups.includes(element.name)){if(element.checked)data[element.name].push(element.value);}
      else if(agreements.includes(element.name))data[element.name]=element.checked;
      else data[element.name]=element.value;
    }
    return data;
  }
  async function load() {
    const result=await api('/me'); application=result.application;files=result.files;
    fill(application.application_data);renderFiles();dirty=false;
    accessStatus.textContent=`Verified as ${application.email}.`;
    status.textContent=application.status==='submitted'?`Application received. Reference: ${application.id}`:'Your draft is ready. Use Save draft before leaving.';
    controls();
  }
  async function save() {
    const result=await api('/me','PUT',{data:collect(),revision:application.revision});
    application.revision=result.revision;
    for(const kind of ['headshot','resume']){
      const file=$(kind).files[0];if(!file)continue;
      status.textContent=`Uploading ${kind==='headshot'?'headshot':'résumé'}…`;
      const signed=await api('/files','POST',{kind,name:file.name,size:file.size});
      const uploaded=await fetch(signed.url,{method:'PUT',body:file,headers:{'Content-Type':signed.content_type},credentials:'omit',signal:AbortSignal.timeout(90000)});
      if(!uploaded.ok)throw new Error('Upload failed. Check your connection, then save again.');
      await api(`/files/${signed.id}/complete`,'POST',{});
      $(kind).value='';
    }
    const current=await api('/me');application=current.application;files=current.files;renderFiles();dirty=false;
    status.textContent='Draft and selected uploads saved. You can return later using a new email link.';
  }
  $('applicationAccess').addEventListener('submit',event=>{
    event.preventDefault();
    if(!$('applicationAccess').reportValidity())return;
    action(async()=>{
      const result=await api('/start','POST',{email:$('accessEmail').value,consent:$('accessConsent').checked},false);
      accessStatus.textContent=result.message;
    },accessStatus);
  });
  $('verifyLink').addEventListener('click',()=>action(async()=>{
    const result=await api('/verify','POST',{token:verificationToken},false);
    token=result.access_token;verificationToken=null;await load();
  },accessStatus));
  $('applicationSignout').addEventListener('click',()=>{
    if(dirty&&!confirm('Leave without saving your latest changes?'))return;
    token=null;application=null;files=[];dirty=false;form.reset();renderFiles();
    if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;
    $('headshotPreview').removeAttribute('src');$('headshotPreview').style.display='none';
    status.textContent='Signed out. Request a new email link to resume.';accessStatus.textContent='';controls();
  });
  $('saveDraft').addEventListener('click',()=>action(save));
  form.addEventListener('submit',event=>{
    event.preventDefault();
    for(const name of ['service_areas','available_days']){
      const inputs=[...form.querySelectorAll(`input[name="${name}"]`)];
      inputs[0].setCustomValidity(inputs.some(x=>x.checked)?'':'Choose at least one option.');
    }
    if(!form.reportValidity())return;
    action(async()=>{
      await save();
      const result=await api('/submit','POST',{revision:application.revision});
      application.status=result.status;dirty=false;status.textContent=`${result.message} Reference: ${result.id}`;
    });
  });
  form.addEventListener('input',event=>{
    dirty=true;
    if(groups.includes(event.target.name))form.querySelector(`input[name="${event.target.name}"]`).setCustomValidity('');
    controls();
  });
  for(const kind of ['headshot','resume'])$(kind).addEventListener('change',()=>{
    const file=$(kind).files[0];$(kind).setCustomValidity('');$(`${kind}Error`).textContent='';
    if(!file){controls();return;}
    const extension=file.name.split('.').pop().toLowerCase();
    const allowed=kind==='headshot'?['jpg','jpeg','png','webp']:['pdf','docx'];
    if(!allowed.includes(extension)||file.size<1||file.size>5*1024*1024){
      $(kind).value='';$(`${kind}Error`).textContent='Choose a supported, nonempty file no larger than 5 MB.';
    }else if(kind==='headshot'){
      if(previewUrl)URL.revokeObjectURL(previewUrl);
      previewUrl=URL.createObjectURL(file);$('headshotPreview').src=previewUrl;$('headshotPreview').style.display='block';
    }
    dirty=true;controls();
  });
  window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  window.addEventListener('pagehide',()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);});
  controls();
  action(async()=>{
    const settings=await api('/config','GET',undefined,false);enabled=settings.enabled===true;
    accessStatus.textContent=enabled?(verificationToken?'Your email link is ready. Select Verify email and continue.':'Enter your email to start or resume.'): 'Applications are not open yet. Please check back later.';
  },accessStatus);
})();
