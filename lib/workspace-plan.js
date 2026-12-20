// A rehearsal contract only: no database access, writes, provisioning or role changes.
const slug=/^[a-z][a-z0-9-]{1,47}$/;
const roles=new Set(['administrator','receptionist','security','host','practitioner']);
const choices={
  historicalRecords:new Set(['migrate','retain-read-only']),
  staffSharing:new Set(['site-only','institution']),
  queueSharing:new Set(['site-only','institution'])
};
function requireSlug(value,kind){if(typeof value!=='string'||!slug.test(value))throw new Error('Invalid '+kind);}
function exactKeys(value,keys,kind){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))throw new Error('Incomplete or unsupported '+kind);
}
export function validateFictionalWorkspacePlan(plan){
  exactKeys(plan,['fictional','institutions','existingRecords','memberships'],'workspace plan');
  if(plan.fictional!==true)throw new Error('A fictional rehearsal plan is required.');
  const {institutions,existingRecords,memberships}=plan;
  if(!Array.isArray(institutions)||institutions.length<2||institutions.length>30||!Array.isArray(memberships)||memberships.length>500)throw new Error('Use 2–30 fictional institutions and no more than 500 assignments.');
  const siteOwners=new Map(),institutionIds=new Set();
  for(const item of institutions){
    exactKeys(item,['id','sites'],'institution');
    requireSlug(item.id,'institution');
    if(institutionIds.has(item.id)||!Array.isArray(item.sites)||!item.sites.length||item.sites.length>30)throw new Error('Institutions must be unique and contain 1–30 sites.');
    institutionIds.add(item.id);
    for(const site of item.sites){
      requireSlug(site,'site');
      if(siteOwners.has(site))throw new Error('Site IDs must be globally unique.');
      siteOwners.set(site,item.id);
    }
  }
  exactKeys(existingRecords,['institution','site',...Object.keys(choices)],'existing-record policy');
  if(!institutionIds.has(existingRecords.institution)||siteOwners.get(existingRecords.site)!==existingRecords.institution)throw new Error('Choose an existing-record owner and site in the same institution.');
  for(const [key,allowed] of Object.entries(choices))if(!allowed.has(existingRecords[key]))throw new Error('Choose an explicit '+key+' policy.');
  const assignmentKeys=new Set(),ownedInstitutions=new Set();
  for(const item of memberships){
    exactKeys(item,['account','institution','site','role'],'membership');requireSlug(item.account,'account');
    if(!institutionIds.has(item.institution)||siteOwners.get(item.site)!==item.institution)throw new Error('A membership cannot reference a site outside its own institution.');
    if(!roles.has(item.role))throw new Error('A membership uses an unsupported role.');
    const key=item.account+'|'+item.institution+'|'+item.site+'|'+item.role;
    if(assignmentKeys.has(key))throw new Error('Duplicate membership.');
    assignmentKeys.add(key);
    if(item.role==='administrator')ownedInstitutions.add(item.institution);
  }
  if(ownedInstitutions.size!==institutionIds.size)throw new Error('Choose an administrator for every fictional institution.');
  return {validation:'fictional-plan-only',institutions:institutionIds.size,sites:siteOwners.size,assignments:assignmentKeys.size,existingRecordsPolicySet:true,applied:false};
}
