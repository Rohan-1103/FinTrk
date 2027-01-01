// Exact INR parsing for supported word forms. Unknown/ambiguous forms are never guessed.
export function normalizeDigits(value:string){return value.replace(/[०-९૦-૯০-৯]/g,char=>String('०१२३४५६७८९'.includes(char)?'०१२३४५६७८९'.indexOf(char):'૦૧૨૩૪૫૬૭૮૯'.includes(char)?'૦૧૨૩૪૫૬૭૮૯'.indexOf(char):'০১২৩৪৫৬৭৮৯'.indexOf(char)))}
const words:Record<string,number>={}
function aliases(value:number,forms:string){for(const form of forms.split('|'))words[form.normalize('NFC')]=value}
const english=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen']
english.forEach((word,index)=>aliases(index,word))
for(const [index,word]of ['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'].entries())aliases((index+2)*10,word)
const regional:[number,string][]=[
 [1,'एक|ek|એક|এক'],[2,'दो|दोन|do|don|બે|দুই'],[3,'तीन|teen|tin|ત્રણ|তিন'],[4,'चार|chaar|char|ચાર|চার'],[5,'पांच|पाँच|पाच|paanch|panch|પાંચ|পাঁচ'],[6,'छह|सहा|छे|chhe|छः|છ|ছয়'],[7,'सात|saat|sat|સાત|সাত'],[8,'आठ|aath|ath|આઠ|আট'],[9,'नौ|नऊ|nau|નવ|নয়'],[10,'दस|दहा|das|daha|દસ|দশ'],
 [11,'ग्यारह|अकरा|gyarah|અગિયાર|এগারো'],[12,'बारह|बारा|barah|બાર|বারো'],[13,'तेरह|तेरा|terah|તેર|তেরো'],[14,'चौदह|चौदा|chaudah|ચૌદ|চোদ্দ'],[15,'पंद्रह|पन्द्रह|पंधरा|pandrah|પંદર|পনেরো'],[16,'सोलह|सोळा|solah|સોળ|ষোলো'],[17,'सत्रह|सतरा|satrah|સત્તર|সতেরো'],[18,'अठारह|अठरा|atharah|અઢાર|আঠারো'],[19,'उन्नीस|एकोणीस|unnis|ઓગણીસ|উনিশ'],
 [20,'बीस|वीस|bees|bis|વીસ|কুড়ি|বিশ'],[21,'इक्कीस|एकवीस|ikkis|એકવીસ|একুশ'],[25,'पच्चीस|पंचवीस|pachis|pachees|પચ્ચીસ|পঁচিশ'],[30,'तीस|तीस|tees|tis|ત્રીસ|ত্রিশ'],[35,'पैंतीस|पस्तीस|paintis|પાંત્રીસ|পঁয়ত্রিশ'],[40,'चालीस|चाळीस|chalis|chaalis|ચાલીસ|চল্লিশ'],[45,'पैंतालीस|पंचेचाळीस|paintalis|પિસ્તાળીસ|পঁয়তাল্লিশ'],[50,'पचास|पन्नास|pachaas|pachas|pannaas|પચાસ|পঞ্চাশ'],[60,'साठ|saath|saathh|sath|સાઠ|ষাট'],[70,'सत्तर|sattar|સિત્તેર|সত্তর'],[75,'पचहत्तर|पंच्याहत्तर|pachhattar|પંચોતેર|পঁচাত্তর'],[80,'अस्सी|ऐंशी|assi|એંસી|আশি'],[90,'नब्बे|नव्वद|nabbe|નેવું|নব্বই'],[95,'पंचानबे|पंच्याण्णव|પંચાણું|পঁচানব্বই'],
 [100,'सौ|शंभर|शंभर|sau|सो|સો|শো|শত|একশো'],[150,'दीडशे|दોઢસો|દોઢસો|দেড়শো|দেড়শ'],[200,'दोशे|दोनशे|બસો|দুইশো|দুশো'],[250,'अडीचशे|અઢીસો|আড়াইশো'],[500,'पाचशे|પાંચસો|পাঁচশো'],
]
regional.forEach(([value,forms])=>aliases(value,forms))
const scales:Record<string,bigint>={thousand:1000n,thousands:1000n,k:1000n,hazar:1000n,hazaar:1000n,'हजार':1000n,'हज़ार':1000n,'હજાર':1000n,'হাজার':1000n,lakh:100000n,lakhs:100000n,lac:100000n,lacs:100000n,'लाख':100000n,'લાખ':100000n,'লাখ':100000n,'লক্ষ':100000n}
export function parseIndianAmount(value:string):{success:true;data:number}|{success:false;reason:string}{
 let text=normalizeDigits(value).normalize('NFC').toLowerCase().trim()
 // The Bengali transcription variant is accepted only with an explicit currency word.
 text=text.replace(/^বিস\s+(?:টাকা|তাকা)$/u,'বিশ টাকা')
 text=text.replace(/^(?:₹|rs\.?|inr|rupees?\b|rupaye\b|rupay\b)\s*/,'').replace(/\s*(?:rupees?|rupaye|rupay|रुपये|रुपए|रुपे|रुपयांचे|रुपयां|रुपयांचा|रुपया|रुपय|રૂપિયા|રૂપિયાનો|રૂપ્યા|টাকা|তাকা)$/,'').trim().replace(/(?<=\p{L})-(?=\p{L})/gu,' ')
 if(!text)return {success:false,reason:'No amount.'}
 if(/^[\d,]+(?:\.\d+)?(?:\s*[\p{L}\p{M}]+)?$/u.test(text)){
  const match=text.match(/^([\d,]+(?:\.\d+)?)(?:\s*([\p{L}\p{M}]+))?$/u)!
  if(match[2]&&!scales[match[2]])return {success:false,reason:'Unknown amount scale.'}
  const numeric=match[1]
  if(numeric.includes(',')&&!/^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/.test(numeric))return {success:false,reason:'Invalid digit grouping.'}
  const [whole,fraction='']=numeric.replaceAll(',','').split('.')
  const multiplier=match[2]?scales[match[2]]:1n
  const divisor=10n**BigInt(fraction.length)
  const numerator=(BigInt(whole)*divisor+BigInt(fraction||'0'))*multiplier*100n
  if(numerator%divisor!==0n)return {success:false,reason:'Amount has fractions of a paise.'}
  return checked(numerator/divisor)
 }
 const fractional=text.match(/^(डेढ़|डेढ|dedh|दीड|દોઢ|দেড়|ढाई|dhai|अडीच|અઢી|আড়াই)\s+(\S+)$/)
 if(fractional){const scale=scales[fractional[2]]??(['सौ','sau','સો','শো'].includes(fractional[2])?100n:null);if(scale)return checked(scale*(['ढाई','dhai','अडीच','અઢી','আড়াই'].includes(fractional[1])?250n:150n))}
 text=text.replace(/^(डेढ़|डेढ|dedh|dedh|दেড়|দেড়)\s+(सौ|sau|শো)$/,'150').replace(/^(ढाई|dhai)\s+(सौ|sau)$/,'250').replace(/^(सवा|sawa)\s+(सौ|sau)$/,'125')
 if(/^\d+$/.test(text))return checked(BigInt(text)*100n)
 const tokens=text.split(/\s+/).filter(word=>word!=='and')
 if(tokens.length===1 && text===tokens[0] && scales[tokens[0]] && !['k','thousands','lakhs','lacs'].includes(tokens[0]))return checked(scales[tokens[0]]*100n)
 let total=0n,group=0n,lastScale=10000000n,lastValue=-1,used=false,hundred=false
 for(const token of tokens){
  if(scales[token]){
   const scale=scales[token]
   if(!used || scale>=lastScale)return {success:false,reason:'Ambiguous scale order.'}
   total+=group*scale;group=0n;lastScale=scale;lastValue=-1;used=false;hundred=false;continue
  }
  if(token==='hundred'||token==='सौ'||token==='सो'||token==='sau'||token==='સો'||token==='শো'||token==='शे'){
   if(hundred||group>=100n)return {success:false,reason:'Ambiguous hundreds.'}
   group=(group||1n)*100n;hundred=true;used=true;lastValue=100;continue
  }
  const amount=/^\d+$/.test(token)?Number(token):words[token]
  if(amount===undefined || !Number.isSafeInteger(amount))return {success:false,reason:'Unknown number expression.'}
  if(used && !(lastValue===100&&amount>0&&amount<100) && !(lastValue>=20&&lastValue%10===0&&amount>0&&amount<10))return {success:false,reason:'Ambiguous adjacent numbers.'}
  group+=BigInt(amount);lastValue=amount;used=true
 }
 return checked((total+group)*100n)
}
function checked(value:bigint):ReturnType<typeof parseIndianAmount>{return value<=0n||value>BigInt(Number.MAX_SAFE_INTEGER)?{success:false,reason:'Amount must be positive and within range.'}:{success:true,data:Number(value)}}
