import { Component, inject, OnInit, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { Session } from '../../core/session';
import { Operations } from '../../core/operations';
import { MedicalDashboard, JourneyEvent } from '../../core/models';
@Component({selector:'app-medical-dashboard',standalone:true,imports:[DatePipe,DecimalPipe],templateUrl:'./medical-dashboard.html',styleUrl:'./medical-dashboard.css'})
export class MedicalDashboardPage implements OnInit{
 private readonly api=inject(Operations);
 readonly session=inject(Session);
 zoneOffset():string{return '+'+String((this.session.settings()?.appointmentUtcOffsetMinutes??120)/60).padStart(2,'0')+'00';}
 readonly date=signal(new Date(Date.now()+(this.session.settings()?.appointmentUtcOffsetMinutes??120)*60000).toISOString().slice(0,10));readonly data=signal<MedicalDashboard|null>(null);readonly history=signal<JourneyEvent[]>([]);readonly selected=signal('');readonly busy=signal(false);readonly error=signal('');
 ngOnInit():void{void this.load();}
 async load():Promise<void>{if(this.busy())return;this.busy.set(true);this.error.set('');try{this.data.set(await this.api.medicalDashboard(this.date()));}catch(e){this.data.set(null);this.fail(e);}finally{this.busy.set(false);}}
 async showHistory(id:string):Promise<void>{this.selected.set(id);this.history.set([]);try{const rows=await this.api.journeyHistory(id);if(this.selected()===id)this.history.set(rows);}catch(e){this.fail(e);}}
 async act(id:string|null,version:number|null,action:string,serviceId?:string):Promise<void>{if(!id||version===null||this.busy())return;this.busy.set(true);this.error.set('');try{await this.api.practitionerAction(id,version,action,serviceId);}catch(e){this.fail(e);}finally{this.busy.set(false);}await this.load();}
 exportSummary():void{const d=this.data();if(!d||d.practitioner||this.busy()||d.date!==this.date())return;const lines=[['Date','Scheduled','Arrived','No-show','Cancelled','Walk-ins','Waiting','Serving','On site','Average wait minutes','Average service minutes','Queue abandoned','Queue abandonment percent'],[d.date,d.stats.scheduled,d.stats.arrived,d.stats.noShow,d.stats.cancelled,d.stats.walkIns,d.stats.waiting,d.stats.serving,d.stats.onSite,d.stats.averageWaitMinutes??'',d.stats.averageServiceMinutes??'',d.stats.abandoned,d.stats.abandonmentRate??'']];const url=URL.createObjectURL(new Blob([lines.map(x=>x.join(',')).join('\n')],{type:'text/csv'}));const a=document.createElement('a');a.href=url;a.download='medical-summary-'+d.date+'.csv';a.click();URL.revokeObjectURL(url);}
 private fail(e:unknown):void{const v=e as {error?:{error?:string},message?:string};this.error.set(v?.error?.error||v?.message||'Unable to load dashboard.');}
}