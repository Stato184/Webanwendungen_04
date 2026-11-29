import { bootstrapApplication } from '@angular/platform-browser';
import { provideIonicAngular } from '@ionic/angular';
import { App } from './app/app';

bootstrapApplication(App, {
    // 'md' = einheitliches Material-Design auf Android und iOS
    providers: [provideIonicAngular({ mode: 'md' })],
}).catch((err) => console.error(err));
