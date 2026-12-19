import { Component, inject, OnInit, signal, computed } from '@angular/core';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { PublicI18n } from '../../core/public-i18n';
import { Operations } from '../../core/operations';
import { AppointmentSlot, BookingConfig, BookingConfirmation } from '../../core/models';
@Component({selector:'app-public-booking',standalone:true,imports:[ReactiveFormsModule,DatePipe],templateUrl:'./public-booking.html',styleUrl:'./public-booking.css'})
export class PublicBooking implements OnInit{
 readonly verificationCode=signal('');readonly codeRequested=signal(false);readonly verificationStatus=signal('');
 readonly i18n=inject(PublicI18n);private readonly api=inject(Operations);private readonly fb=inject(FormBuilder);
 readonly config=signal<BookingConfig|null>(null);readonly slots=signal<AppointmentSlot[]>([]);readonly selected=signal<AppointmentSlot|null>(null);readonly confirmation=signal<BookingConfirmation|null>(null);readonly error=signal('');readonly busy=signal(false);readonly searched=signal(false);private requestKey=crypto.randomUUID();
 readonly service=signal('');readonly hostId=signal('');readonly date=signal('');
 readonly services=computed(()=>[...new Set(this.config()?.practitioners.flatMap(p=>p.services)||[])].sort());
 readonly providers=computed(()=>this.config()?.practitioners.filter(p=>p.services.includes(this.service()))||[]);
 readonly form=this.fb.nonNullable.group({name:['',[Validators.required,Validators.maxLength(120)]],phone:['',[Validators.required,Validators.pattern(/^[+0-9 ()-]{7,25}$/)]],email:['',[Validators.email,Validators.maxLength(120)]],notificationConsent:[false],privacyAccepted:[false,Validators.requiredTrue]});
 async ngOnInit():Promise<void>{try{const c=await this.api.bookingConfig();this.config.set(c);this.date.set(c.today);}catch(e){this.fail(e);}}
 zoneOffset():string{return '+'+String((this.config()?.utcOffsetMinutes??120)/60).padStart(2,'0')+'00';}
 resetSlots():void{this.slots.set([]);this.selected.set(null);this.searched.set(false);}
 async find():Promise<void>{if(!this.service()||!this.date()||this.busy())return;this.busy.set(true);this.error.set('');this.resetSlots();try{this.slots.set(await this.api.publicSlots(this.date(),this.service(),this.hostId()));this.searched.set(true);}catch(e){this.fail(e);}finally{this.busy.set(false);}}
 pick(slot:AppointmentSlot):void{if(this.selected()!==slot)this.requestKey=crypto.randomUUID();this.selected.set(slot);}
 async book():Promise<void>{const slot=this.selected();if(!slot||this.form.invalid||this.busy()){this.form.markAllAsTouched();return;}this.busy.set(true);this.error.set('');try{this.confirmation.set(await this.api.bookPublic({...this.form.getRawValue(),hostId:slot.hostId,service:this.service(),scheduledFor:slot.scheduledFor,requestKey:this.requestKey}));this.form.reset();window.setTimeout(()=>document.querySelector<HTMLElement>('#booking-confirmation')?.focus(),0);}catch(e){this.fail(e);}finally{this.busy.set(false);}}
 async refreshConfirmation():Promise<void>{const booking=this.confirmation();if(!booking||this.busy())return;this.busy.set(true);this.error.set('');try{this.confirmation.set(await this.api.bookingConfirmation(booking.reference,this.requestKey));}catch(e){this.fail(e);}finally{this.busy.set(false);}}
 async verifyPhone(confirmCode=false):Promise<void>{
  const booking=this.confirmation();if(!booking?.notificationVerificationAvailable||booking.notificationVerified||this.busy()||(confirmCode&&!/^\d{6}$/.test(this.verificationCode())))return;
  this.busy.set(true);this.error.set('');
  try{
   const result=await this.api.verifyBookingPhone(booking.reference,this.requestKey,confirmCode?this.verificationCode():undefined);
   if(result.verified){this.verificationCode.set('');this.confirmation.set({...booking,notificationVerified:true});this.verificationStatus.set('Mobile updates enabled.');}
   else{this.codeRequested.set(true);this.verificationStatus.set('Code sent. It expires in 10 minutes.');}
  }catch(e){this.fail(e);}finally{this.busy.set(false);}
 }
 private fail(e:unknown):void{const v=e as {error?:{error?:string},message?:string};this.error.set(v?.error?.error||v?.message||'Unable to complete booking. Contact reception.');}
}
