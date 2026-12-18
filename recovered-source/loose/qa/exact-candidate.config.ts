import base from '../../playwright.config';
import {resolve} from 'node:path';
export default {...base,testDir:resolve('e2e'),reporter:[['line'],[resolve('e2e/support/redacted-reporter.ts')]],webServer:[{command:'node scripts/serve-catalog.mjs',cwd:process.cwd(),url:'http://127.0.0.1:4173',reuseExistingServer:false,timeout:30000}]};
