import { Component, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { KioskConfig, QueueTicket } from '../../core/models';
import { QueueApi } from '../../core/queue';

type DisplayTicket=Pick<QueueTicket,'ticketNumber'|'status'|'desk'>&{service:string};

@Component({selector:'app-queue-display',standalone:true,templateUrl:'./queue-display.html',styleUrl:'./queue-display.css'})
export class QueueDisplay implements OnInit,OnDestroy {
  private readonly api=inject(QueueApi);
  readonly config=signal<KioskConfig|null>(null);
  readonly items=signal<DisplayTicket[]>([]);
  readonly time=signal(new Date());
  readonly announcements=signal(localStorage.getItem('queue-announcements')==='1');
  readonly announcement=signal('');
  private called=new Set<string>();
  private timer?:number;

  ngOnInit():void{void this.load();this.timer=window.setInterval(()=>void this.load(),5000);}
  ngOnDestroy():void{clearInterval(this.timer);window.speechSynthesis?.cancel();}
  toggleAnnouncements():void{this.announcements.update(v=>!v);localStorage.setItem('queue-announcements',this.announcements()?'1':'0');if(this.announcements()){const current=this.items().find(x=>x.status==='called');if(current)this.speak(current);}}
  async load():Promise<void>{
    try{
      const [next,configuration]=await Promise.all([this.api.display() as Promise<DisplayTicket[]>,this.api.kioskConfig()]);
      this.config.set(configuration);
      const newlyCalled=next.filter(item=>item.status==='called'&&!this.called.has(item.ticketNumber));
      if(newlyCalled.length){if(this.announcements())for(const item of newlyCalled)this.speak(item);else this.announcement.set(newlyCalled.map(item=>this.messageFor(item)).join(' '));}
      this.items.set(next);this.called=new Set(next.filter(item=>item.status==='called').map(item=>item.ticketNumber));this.time.set(new Date());
    }catch{/* Keep the most recent display during a short connection loss. */}
  }
  private messageFor(item:DisplayTicket):string{return `Ticket ${item.ticketNumber.split('').join(' ')}, please proceed to ${item.desk||'the service desk'}.`;}
  private speak(item:DisplayTicket):void{const message=this.messageFor(item);this.announcement.set(message);if('speechSynthesis'in window&&'SpeechSynthesisUtterance'in window)window.speechSynthesis.speak(new SpeechSynthesisUtterance(message));}
}
