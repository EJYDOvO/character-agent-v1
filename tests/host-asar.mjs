// The selected Host's app.asar on any platform (scripts/host-runtime.cjs):
// Windows <root>/resources/app.asar, macOS <app>/Contents/Resources/app.asar.
import {createRequire} from 'node:module';
const {hostLayout}=createRequire(import.meta.url)('../scripts/host-runtime.cjs');
export const hostAsar=root=>hostLayout(root??(process.env.DSH_CHARACTER_HOST_ROOT||process.env.DSH_INSTALL_ROOT)).asar;
