"""Evaluation only: synthetic commands, never production audio/transcripts.
Requires edge-tts and imageio-ffmpeg in the supplied --tool-path (not app deps).
"""
import argparse, asyncio, hashlib, json, pathlib, subprocess, sys

parser=argparse.ArgumentParser()
parser.add_argument('--tool-path',default='.cache/spec35-python')
args=parser.parse_args()
sys.path.insert(0,str(pathlib.Path(args.tool_path).resolve()))
import edge_tts
import imageio_ffmpeg

root=pathlib.Path(__file__).resolve().parents[1]/'evaluation'/'spec35-audio'
root.mkdir(parents=True,exist_ok=True)
cases=[
 ('en-IN','en-IN-NeerjaNeural','English','Spent forty rupees on tea.',4000),
 ('en-GB','en-GB-SoniaNeural','English','Spent forty rupees on tea, sorry, thirty five rupees.',3500),
 ('hi-IN','hi-IN-SwaraNeural','Hindi','चाय पर चालीस रुपये खर्च किए।',4000),
 ('mixed-IN','hi-IN-SwaraNeural','Hinglish','मैंने chai पर forty rupees खर्च किए।',4000),
 ('mr-IN','mr-IN-AarohiNeural','Marathi','चहावर चाळीस रुपये खर्च केले.',4000),
 ('gu-IN','gu-IN-DhwaniNeural','Gujarati','ચા પર ચાલીસ રૂપિયા ખર્ચ્યા.',4000),
 ('bn-IN','bn-IN-TanishaaNeural','Bengali','চায়ে চল্লিশ টাকা খরচ করেছি।',4000),
 ('query-en-IN','en-IN-NeerjaNeural','English','How much did I spend this month?',None),
 ('query-hi-IN','hi-IN-SwaraNeural','Hindi','इस महीने कुल खर्च कितना है?',None),
]
async def main():
 manifest=[]
 for locale,voice,language,text,amount in cases:
  mp3=root/f'{locale}.mp3'
  if not mp3.exists() or mp3.stat().st_size==0:
   await asyncio.wait_for(edge_tts.Communicate(text,voice).save(str(mp3)),45)
  for noise in [False,True]:
   name=f'{locale}-'+('noise' if noise else 'clean')+'.wav'
   target=root/name
   command=[imageio_ffmpeg.get_ffmpeg_exe(),'-hide_banner','-loglevel','error','-y','-i',str(mp3)]
   if noise:
    command+=['-f','lavfi','-i','anoisesrc=color=pink:amplitude=0.025:seed=35','-filter_complex','[0:a][1:a]amix=inputs=2:duration=first:normalize=0','-ar','16000','-ac','1',str(target)]
   else:command+=['-ar','16000','-ac','1',str(target)]
   subprocess.run(command,check=True,timeout=30)
   manifest.append({'id':name.removesuffix('.wav'),'file':name,'sha256':hashlib.sha256(target.read_bytes()).hexdigest(),'language':language,'voice':voice,'text':text,'noise':'seeded pink noise amplitude 0.025' if noise else 'none','provenance':'Synthetic Microsoft Edge TTS; regional voice simulation, not consented human accent evidence.','expected':{'status':'financial' if amount is None else 'proposals','transactions':[] if amount is None else [{'type':'expense','amountPaise':amount,'category':'Food & Drink','paymentMethod':'Unspecified'}]}})
  print(locale,flush=True)
 (root/'manifest.json').write_text(json.dumps({'policy':'Synthetic evaluation only. No production recordings. Not evidence of real speaker/accent performance.','cases':manifest},ensure_ascii=False,indent=2),encoding='utf-8')
asyncio.run(main())
