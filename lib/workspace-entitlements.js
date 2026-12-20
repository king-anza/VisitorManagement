const features=Object.freeze(['visitors','appointments','queues','public-booking']);
const modules=Object.freeze({visitorsEnabled:'visitors',appointmentsEnabled:'appointments',queueEnabled:'queues',publicBookingEnabled:'public-booking'});
export function readWorkspaceEntitlements(value){
  if(value==null||value==='')return features;
  if(typeof value!=='string')throw new Error('WORKSPACE_ENTITLEMENTS must be a comma-separated capability list.');
  if(value==='none')return Object.freeze([]);
  const requested=value.split(',').map(item=>item.trim());
  if(requested.some(item=>!features.includes(item))||new Set(requested).size!==requested.length)throw new Error('WORKSPACE_ENTITLEMENTS has an unknown or duplicate capability.');
  if(requested.includes('public-booking')&&!requested.includes('appointments'))throw new Error('Public booking requires the appointment entitlement.');
  return Object.freeze(features.filter(feature=>requested.includes(feature)));
}
export function effectiveWorkspaceModule(module,settings,entitlements){
  const feature=modules[module];
  if(!feature||!entitlements.includes(feature)||settings[module]===false)return false;
  return module!=='publicBookingEnabled'||settings.publicBookingEnabled===true&&effectiveWorkspaceModule('appointmentsEnabled',settings,entitlements);
}
