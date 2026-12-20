import { ChangeDetectorRef, Component, inject, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Employee, QueueService, InstitutionType, PublicTheme, RetentionPreview } from '../../core/models';
import { Operations } from '../../core/operations';
import { QueueApi } from '../../core/queue';
import { Session } from '../../core/session';

@Component({selector:'app-settings',standalone:true,imports:[ReactiveFormsModule],templateUrl:'./settings.html',styleUrl:'./settings.css'})
export class Settings implements OnInit {
  private readonly api=inject(Operations);
  private readonly changeDetector=inject(ChangeDetectorRef);
  private readonly fb=inject(FormBuilder);
  private readonly session=inject(Session);
  private readonly queueApi=inject(QueueApi);
  readonly hosts=signal<Employee[]>([]);readonly services=signal<QueueService[]>([]);
  readonly workspaceEntitlements=signal<string[]|null>(null);
  readonly retention=signal<RetentionPreview|null>(null);
  readonly error=signal('');
  readonly message=signal('');
  readonly busy=signal(false);
  readonly form=this.fb.nonNullable.group({
    institutionType:this.fb.nonNullable.control<InstitutionType>('corporate',Validators.required),
    visitorsEnabled:[true],appointmentsEnabled:[true],queueEnabled:[true],publicBookingEnabled:[false],
    publicLogo:[''],publicDeskLabel:['Reception'],
    brandMark:['w.',[Validators.required,Validators.maxLength(8)]],welcomeText:['',Validators.maxLength(250)],publicTheme:this.fb.nonNullable.control<PublicTheme>('classic'),
    kioskWalkInHostId:[''],kioskWalkInQueueId:[''],kioskAppointmentQueueId:[''],
    closureDates:[''],appointmentTimeZone:['Africa/Johannesburg',Validators.required],
    organisationName:['',Validators.required],siteName:['',Validators.required],
    privacyNotice:['',Validators.required],biometricNotice:['',Validators.required],
    categories:['',Validators.required],company:[false],email:[false],phone:[false],
    destination:[false],expectedDeparture:[false],vehicle:[false],
    capacityLimit:[250,[Validators.required,Validators.min(1),Validators.max(100000)]],
    retentionDays:[365,[Validators.required,Validators.min(30),Validators.max(3650)]],
    queueRetentionDays:[90,[Validators.required,Validators.min(1),Validators.max(3650)]],
    kioskTimeoutSeconds:[120,[Validators.required,Validators.min(30),Validators.max(1800)]]
  });

  async ngOnInit():Promise<void>{await this.load();}
  async load():Promise<void>{
    try{
      const [s,r,hosts,services]=await Promise.all([this.api.settings(),this.api.retention(),this.api.employees().catch(()=>[]),this.queueApi.services().catch(()=>[])]);
      this.workspaceEntitlements.set(s.workspaceEntitlements||null);
      this.hosts.set(hosts.filter(h=>h.active));this.services.set(services.filter(q=>q.active));
      const required=new Set(s.requiredFields);
      this.form.reset({
        institutionType:s.institutionType||'corporate',kioskWalkInHostId:s.kioskWalkInHostId||'',kioskWalkInQueueId:s.kioskWalkInQueueId||'',kioskAppointmentQueueId:s.kioskAppointmentQueueId||'',visitorsEnabled:s.visitorsEnabled!==false,appointmentsEnabled:s.appointmentsEnabled!==false,queueEnabled:s.queueEnabled!==false,publicBookingEnabled:s.publicBookingEnabled===true,publicLogo:s.publicLogo||'',publicDeskLabel:s.publicDeskLabel||'Reception',brandMark:s.brandMark||'w.',welcomeText:s.welcomeText||'',publicTheme:s.publicTheme||'classic',closureDates:(s.closureDates||[]).join('\n'),appointmentTimeZone:s.appointmentTimeZone||'Africa/Johannesburg',organisationName:s.organisationName,siteName:s.siteName,privacyNotice:s.privacyNotice,
        biometricNotice:s.biometricNotice||'Biometric verification is optional. You may choose manual assistance instead.',
        categories:s.categories.join('\n'),company:required.has('company'),email:required.has('email'),
        phone:required.has('phone'),destination:required.has('destination'),
        expectedDeparture:required.has('expectedDeparture'),vehicle:required.has('vehicle'),
        capacityLimit:s.capacityLimit,retentionDays:s.retentionDays||365,queueRetentionDays:s.queueRetentionDays||90,kioskTimeoutSeconds:s.kioskTimeoutSeconds||120
      });
      this.retention.set(r);
    }catch(e){this.fail(e);}
  }
  available(feature:string):boolean{return this.workspaceEntitlements()?.includes(feature)??true;}
  readLogo(event:Event):void{
    const input=event.target as HTMLInputElement,file=input.files?.[0];
    if(!file)return;
    input.value='';
    if(file.type!=='image/png'||file.size>16384){this.error.set('Choose a PNG logo no larger than 16 KB.');return;}
    this.error.set('');
    const reader=new FileReader();
    reader.onload=()=>{if(typeof reader.result==='string')this.form.controls.publicLogo.setValue(reader.result);this.changeDetector.markForCheck();};
    reader.onerror=()=>this.error.set('Unable to read the logo file.');
    reader.readAsDataURL(file);
  }
  async save():Promise<void>{
    if(this.form.invalid){this.form.markAllAsTouched();return;}
    this.busy.set(true);this.error.set('');
    try{
      const v=this.form.getRawValue();
      const fields=['company','email','phone','destination','expectedDeparture','vehicle'].filter(k=>v[k as keyof typeof v]===true);
      const saved=await this.api.saveSettings({
        institutionType:v.institutionType,kioskWalkInHostId:v.kioskWalkInHostId,kioskWalkInQueueId:v.kioskWalkInQueueId,kioskAppointmentQueueId:v.kioskAppointmentQueueId,visitorsEnabled:v.visitorsEnabled,appointmentsEnabled:v.appointmentsEnabled,queueEnabled:v.queueEnabled,publicBookingEnabled:v.publicBookingEnabled,publicLogo:v.publicLogo,publicDeskLabel:v.publicDeskLabel,brandMark:v.brandMark,welcomeText:v.welcomeText,publicTheme:v.publicTheme,appointmentTimeZone:v.appointmentTimeZone,closureDates:v.closureDates.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),organisationName:v.organisationName,siteName:v.siteName,privacyNotice:v.privacyNotice,
        biometricNotice:v.biometricNotice,categories:v.categories.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),
        requiredFields:fields,capacityLimit:v.capacityLimit,retentionDays:v.retentionDays,queueRetentionDays:v.queueRetentionDays,kioskTimeoutSeconds:v.kioskTimeoutSeconds
      });
      this.session.settings.set(saved);this.message.set('Workspace settings saved.');await this.load();
    }catch(e){this.fail(e);}finally{this.busy.set(false);}
  }
  async runAppointmentRetention():Promise<void>{
    if(!this.retention()?.patientRetentionPilotEnabled||!confirm('Anonymise eligible historical patient appointments? Use only after retention policy and backups have been reviewed.'))return;
    this.busy.set(true);this.error.set('');
    try{const result=await this.api.runAppointmentRetention();this.message.set(result.anonymized+' historical appointments anonymised.');await this.load();}
    catch(e){this.fail(e);}finally{this.busy.set(false);}
  }
  async runRetention():Promise<void>{
    if(!confirm('Permanently anonymise all eligible completed visitor records?'))return;
    this.busy.set(true);
    try{const result=await this.api.runRetention() as {anonymized:number;queueAnonymized?:number};this.message.set(`${result.anonymized} visitor records and ${result.queueAnonymized||0} queue tickets anonymised.`);await this.load();}
    catch(e){this.fail(e);}finally{this.busy.set(false);}
  }
  private fail(e:unknown):void{const v=e as {error?:{error?:string},message?:string};this.error.set(v?.error?.error||v?.message||'Unable to update settings.');}
}
