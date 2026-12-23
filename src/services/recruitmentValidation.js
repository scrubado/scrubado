"use strict";
const MAX_FILE = 5 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class RecruitmentError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = message => { throw new RecruitmentError(400, message); };
const textFields = { first_name:100, last_name:100, middle_name:100, preferred_name:100,
  phone:30, city:100, postal_code:5, bio:3000, work_history:10000, interview_availability:2000, available_start_date:10 };
const choices = {
  state:['RI','MA','CT','OTHER'], preferred_contact:['email','phone','sms'],
  experience:['none','under_1','1_3','3_5','5_plus'], preferred_hours:['morning','afternoon','evening','flexible'],
  reliable_transportation:['yes','no'], has_supplies:['yes','no','partial']
};
const groups = {
  service_areas:['Providence','Cranston','Johnston','Warwick','Lincoln','Cumberland','Pawtucket'],
  available_days:['monday','tuesday','wednesday','thursday','friday','saturday','sunday'],
  specialties:['standard','deep','move','airbnb','commercial','learning']
};
const agreements = ['trial_acknowledged','age_confirmed','individual_cleaner','screening_acknowledged','information_certified','recruitment_consent'];
function email(value) {
  if (typeof value !== 'string') fail('Enter a valid email address.');
  const result = value.trim().toLowerCase();
  if (result.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail('Enter a valid email address.');
  return result;
}
function application(value, final = false, files = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Application details must be an object.');
  const out = {};
  const known = new Set([...Object.keys(textFields), ...Object.keys(choices), ...Object.keys(groups), ...agreements]);
  for (const key of Object.keys(value)) if (!known.has(key)) fail('Unrecognized application field.');
  for (const [key,max] of Object.entries(textFields)) {
    const item = value[key] ?? '';
    if (typeof item !== 'string' || item.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(item)) fail(`Invalid ${key.replaceAll('_',' ')}.`);
    out[key] = item.trim();
  }
  for (const [key,allowed] of Object.entries(choices)) {
    const item = value[key] ?? '';
    if (item !== '' && !allowed.includes(item)) fail(`Invalid ${key.replaceAll('_',' ')}.`);
    out[key] = item;
  }
  for (const [key,allowed] of Object.entries(groups)) {
    const items = value[key] ?? [];
    if (!Array.isArray(items) || items.length > allowed.length || items.some(x=>!allowed.includes(x))) fail(`Invalid ${key.replaceAll('_',' ')}.`);
    out[key] = [...new Set(items)];
  }
  for (const key of agreements) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') fail('Agreement values must be true or false.');
    out[key] = value[key] === true;
  }
  if (out.postal_code && !/^\d{5}$/.test(out.postal_code)) fail('Enter a five-digit ZIP code.');
  if (out.available_start_date) {
    const date = new Date(out.available_start_date+'T12:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(out.available_start_date) || Number.isNaN(date.getTime()) || date.toISOString().slice(0,10)!==out.available_start_date) fail('Enter a valid start date.');
  }
  if (final) {
    for (const key of ['first_name','last_name','phone','city','postal_code','bio','interview_availability','available_start_date',...Object.keys(choices)]) {
      if (!out[key]) fail(`Complete ${key.replaceAll('_',' ')}.`);
    }
    if (out.phone.replace(/\D/g,'').length < 7) fail('Enter a valid phone number.');
    if (!out.service_areas.length || !out.available_days.length) fail('Select at least one service area and available day.');
    if (agreements.some(key=>!out[key])) fail('Confirm all applicant agreements.');
    if (!files.some(f=>f.kind==='headshot' && f.state==='ready')) fail('Upload and verify your headshot.');
    if (!out.work_history && !files.some(f=>f.kind==='resume' && f.state==='ready')) fail('Enter work history or upload a résumé.');
  }
  return out;
}
const types = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp', pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
function upload(value) {
  if (!value || !['headshot','resume'].includes(value.kind)) fail('Invalid upload kind.');
  const name = value.name;
  if (typeof name!=='string' || !name.trim() || name.length>255 || /[\x00-\x1f\\/]/.test(name)) fail('Invalid filename.');
  const extension = name.split('.').pop().toLowerCase();
  const allowed = value.kind==='headshot' ? ['jpg','jpeg','png','webp'] : ['pdf','docx'];
  if (!allowed.includes(extension)) fail('Choose a supported file type.');
  if (!Number.isInteger(value.size) || value.size<1 || value.size>MAX_FILE) fail('Files must be nonempty and no larger than 5 MB.');
  return { kind:value.kind, name, size:value.size, type:types[extension] };
}
module.exports = { MAX_FILE, UUID, RecruitmentError, email, application, upload, agreements };
