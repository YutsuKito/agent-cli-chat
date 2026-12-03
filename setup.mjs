import {randomBytes} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
try {
 await writeFile(new URL('.env',import.meta.url),
  'BRIDGE_TOKEN='+randomBytes(32).toString('hex')+'\nBRIDGE_PORT=8765\nAGY_STRICT_PROFILE=0\n',
  {flag:'wx',mode:0o600});
 console.log('.env criado. O token local está no arquivo e não foi impresso.');
} catch(e) {
 if(e.code!=='EEXIST') throw e;
 console.log('.env já existe; preservado.');
}
