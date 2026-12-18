import {getPersonalization} from './preferences'

// English source strings are stable keys. Missing translations retain English.
// Add a catalog here for another interface locale; never translate stored records.
const hi:Record<string,string>={
 Home:'होम',Transactions:'लेन-देन',Goals:'लक्ष्य',Profile:'प्रोफ़ाइल',Preferences:'प्राथमिकताएँ',
 'Display name':'प्रदर्शित नाम','Preferred voice language':'पसंदीदा वॉइस भाषा','Assistant response language':'सहायक के उत्तर की भाषा','Interface language':'इंटरफ़ेस की भाषा',
 Appearance:'रूप',Light:'हल्का',Dark:'गहरा',System:'सिस्टम','Save preferences':'प्राथमिकताएँ सहेजें','Preferences saved.':'प्राथमिकताएँ सहेजी गईं।',
 'Default dashboard reporting period':'डैशबोर्ड की डिफ़ॉल्ट अवधि','Preferred payment method':'पसंदीदा भुगतान विधि','Financial week starts on':'वित्तीय सप्ताह का पहला दिन',
 'Text size':'अक्षरों का आकार',Standard:'सामान्य',Large:'बड़ा','Extra large':'बहुत बड़ा','Reduce motion':'गतिविधि कम करें','Higher contrast':'अधिक कंट्रास्ट','Simplified dashboard':'सरल डैशबोर्ड',
 Today:'आज','This Week':'इस सप्ताह','This Month':'इस महीने','This Year':'इस वर्ष','Custom Range':'कस्टम अवधि',Monday:'सोमवार',Sunday:'रविवार',Saturday:'शनिवार',
 'Common descriptions and merchant aliases':'आम विवरण और व्यापारी उपनाम','Add alias':'उपनाम जोड़ें','Remove alias':'उपनाम हटाएँ','Alias phrase':'उपनाम वाक्यांश','Transaction description':'लेन-देन का विवरण',Merchant:'व्यापारी','Category (optional)':'श्रेणी (वैकल्पिक)','Payment method (optional)':'भुगतान विधि (वैकल्पिक)','No override':'कोई बदलाव नहीं',
 'Your money at a glance':'आपके पैसों का सारांश','Your money. Your voice.':'आपके पैसे। आपकी आवाज़।','A clearer picture':'एक स्पष्ट तस्वीर',
 'Reporting period':'रिपोर्टिंग अवधि','Financial overview':'वित्तीय सारांश','Net savings':'शुद्ध बचत',Income:'आय',Expenses:'खर्च',Expense:'खर्च',Refund:'वापसी','Today\'s expenses':'आज का खर्च','Savings rate':'बचत दर','Recent transactions':'हाल के लेन-देन','Explore insights':'विश्लेषण देखें',
 'Spending trend':'खर्च का रुझान','Expense categories':'खर्च की श्रेणियाँ','View daily spending data':'दैनिक खर्च का डेटा देखें',
 'Add transaction':'लेन-देन जोड़ें','Edit transaction':'लेन-देन बदलें','Delete transaction':'लेन-देन हटाएँ','Save transaction':'लेन-देन सहेजें',Description:'विवरण','Amount (₹)':'राशि (₹)',Category:'श्रेणी','Payment method':'भुगतान विधि',Date:'तारीख','Start date':'आरंभ तारीख','End date':'अंतिम तारीख',
 Cancel:'रद्द करें',Restore:'वापस लाएँ',Delete:'हटाएँ',Edit:'बदलें',Close:'बंद करें','Recently deleted':'हाल ही में हटाए गए','No recoverable transactions.':'वापस लाने योग्य कोई लेन-देन नहीं।','Confirm restoration':'वापस लाने की पुष्टि करें','No transactions yet':'अभी कोई लेन-देन नहीं','No goals yet':'अभी कोई लक्ष्य नहीं','Create goal':'लक्ष्य बनाएँ','Add goal':'लक्ष्य जोड़ें',
 'Reports and Export':'रिपोर्ट और निर्यात','Open Reports and Export':'रिपोर्ट और निर्यात खोलें','Generate report preview':'रिपोर्ट का पूर्वावलोकन बनाएँ',
 Sync:'सिंक','Sync Now':'अभी सिंक करें',Synchronization:'सिंक्रनाइज़ेशन','Main navigation':'मुख्य नेविगेशन','Microphone: open assistant':'माइक्रोफ़ोन: सहायक खोलें','Skip to main content':'मुख्य सामग्री पर जाएँ',
 'FinTrk assistant':'FinTrk सहायक','Text command':'लिखित निर्देश','Interpret command':'निर्देश समझें','Start recording':'रिकॉर्डिंग शुरू करें','Stop recording':'रिकॉर्डिंग रोकें','Close assistant':'सहायक बंद करें','Try speaking':'बोलकर देखें','New Conversation':'नई बातचीत',
 'View details':'विवरण देखें','Mark as read':'पढ़ा हुआ चिह्नित करें',Notifications:'सूचनाएँ','Alert settings':'अलर्ट सेटिंग','Refresh alerts':'अलर्ट ताज़ा करें',
 Cash:'नकद','Debit Card':'डेबिट कार्ड','Credit Card':'क्रेडिट कार्ड','Bank Transfer':'बैंक हस्तांतरण',Wallet:'वॉलेट',Other:'अन्य',Unspecified:'निर्दिष्ट नहीं',Automatic:'स्वचालित',
 'Sign out':'साइन आउट','Account email':'खाते का ईमेल','Send sign-in code':'साइन-इन कोड भेजें','Sign-in code':'साइन-इन कोड','Verify sign-in code':'साइन-इन कोड जाँचें',Account:'खाता',Privacy:'गोपनीयता',
 'No expenses in this period.':'इस अवधि में कोई खर्च नहीं।','No expenses to break down yet.':'अभी श्रेणियों में दिखाने के लिए कोई खर्च नहीं।',
}
const mr:Record<string,string>={
 Home:'मुख्यपृष्ठ',Transactions:'व्यवहार',Goals:'ध्येये',Profile:'प्रोफाइल',Preferences:'प्राधान्ये',
 'Display name':'दर्शवायचे नाव','Preferred voice language':'पसंतीची व्हॉइस भाषा','Assistant response language':'सहाय्यकाच्या उत्तराची भाषा','Interface language':'इंटरफेसची भाषा',
 Appearance:'देखावा',Light:'फिकट',Dark:'गडद',System:'प्रणाली','Save preferences':'प्राधान्ये जतन करा','Preferences saved.':'प्राधान्ये जतन केली.',
 'Default dashboard reporting period':'डॅशबोर्डचा पूर्वनिर्धारित कालावधी','Preferred payment method':'पसंतीची देयक पद्धत','Financial week starts on':'आर्थिक आठवड्याचा पहिला दिवस',
 'Text size':'अक्षरांचा आकार',Standard:'सामान्य',Large:'मोठा','Extra large':'खूप मोठा','Reduce motion':'हालचाल कमी करा','Higher contrast':'अधिक रंगविरोध','Simplified dashboard':'सुलभ डॅशबोर्ड',
 Today:'आज','This Week':'या आठवड्यात','This Month':'या महिन्यात','This Year':'या वर्षात','Custom Range':'निवडलेला कालावधी',Monday:'सोमवार',Sunday:'रविवार',Saturday:'शनिवार',
 'Common descriptions and merchant aliases':'नेहमीची वर्णने आणि व्यापाऱ्यांची टोपणनावे','Add alias':'टोपणनाव जोडा','Remove alias':'टोपणनाव काढा','Alias phrase':'टोपणनावाचा वाक्यांश','Transaction description':'व्यवहाराचे वर्णन',Merchant:'व्यापारी','Category (optional)':'श्रेणी (ऐच्छिक)','Payment method (optional)':'देयक पद्धत (ऐच्छिक)','No override':'बदल करू नका',
 'Your money at a glance':'तुमच्या पैशांचा आढावा','Your money. Your voice.':'तुमचे पैसे. तुमचा आवाज.','A clearer picture':'एक स्पष्ट चित्र',
 'Reporting period':'अहवालाचा कालावधी','Financial overview':'आर्थिक आढावा','Net savings':'निव्वळ बचत',Income:'उत्पन्न',Expenses:'खर्च',Expense:'खर्च',Refund:'परतावा',"Today's expenses":'आजचा खर्च','Savings rate':'बचतीचा दर','Recent transactions':'अलीकडील व्यवहार','Explore insights':'विश्लेषण पाहा',
 'Spending trend':'खर्चाचा कल','Expense categories':'खर्चाच्या श्रेणी','View daily spending data':'दैनिक खर्चाचा डेटा पाहा',
 'Add transaction':'व्यवहार जोडा','Edit transaction':'व्यवहार बदला','Delete transaction':'व्यवहार हटवा','Save transaction':'व्यवहार जतन करा',Description:'वर्णन','Amount (₹)':'रक्कम (₹)',Category:'श्रेणी','Payment method':'देयक पद्धत',Date:'तारीख','Start date':'सुरुवातीची तारीख','End date':'शेवटची तारीख',
 Cancel:'रद्द करा',Restore:'पुनर्संचयित करा',Delete:'हटवा',Edit:'बदला',Close:'बंद करा','Recently deleted':'अलीकडे हटवलेले','No recoverable transactions.':'पुनर्संचयित करता येणारे व्यवहार नाहीत.','Confirm restoration':'पुनर्संचयित करण्याची पुष्टी करा','No transactions yet':'अद्याप व्यवहार नाहीत','No goals yet':'अद्याप ध्येये नाहीत','Create goal':'ध्येय तयार करा','Add goal':'ध्येय जोडा',
 'Reports and Export':'अहवाल आणि निर्यात','Open Reports and Export':'अहवाल आणि निर्यात उघडा','Generate report preview':'अहवालाचे पूर्वावलोकन तयार करा',
 Sync:'समक्रमण','Sync Now':'आत्ता समक्रमित करा',Synchronization:'समक्रमण','Main navigation':'मुख्य नेव्हिगेशन','Microphone: open assistant':'मायक्रोफोन: सहाय्यक उघडा','Skip to main content':'मुख्य मजकुरावर जा',
 'FinTrk assistant':'FinTrk सहाय्यक','Text command':'लिखित सूचना','Interpret command':'सूचना समजून घ्या','Start recording':'रेकॉर्डिंग सुरू करा','Stop recording':'रेकॉर्डिंग थांबवा','Close assistant':'सहाय्यक बंद करा','Try speaking':'बोलून पाहा','New Conversation':'नवीन संभाषण',
 'View details':'तपशील पाहा','Mark as read':'वाचले म्हणून चिन्हांकित करा',Notifications:'सूचना','Alert settings':'सूचना सेटिंग्ज','Refresh alerts':'सूचना अद्ययावत करा',
 Cash:'रोख','Debit Card':'डेबिट कार्ड','Credit Card':'क्रेडिट कार्ड','Bank Transfer':'बँक हस्तांतरण',Wallet:'वॉलेट',Other:'इतर',Unspecified:'नमूद केलेले नाही',Automatic:'स्वयंचलित',
 'Sign out':'साइन आउट','Account email':'खात्याचा ईमेल','Send sign-in code':'साइन-इन कोड पाठवा','Sign-in code':'साइन-इन कोड','Verify sign-in code':'साइन-इन कोड तपासा',Account:'खाते',Privacy:'गोपनीयता',
 'No expenses in this period.':'या कालावधीत खर्च नाही.','No expenses to break down yet.':'श्रेणीनुसार दाखवण्यासाठी अद्याप खर्च नाही.',
}
Object.assign(hi,{
 'Search description, category or merchant':'विवरण, श्रेणी या व्यापारी खोजें','Category filter':'श्रेणी फ़िल्टर','Payment method filter':'भुगतान विधि फ़िल्टर','All transactions':'सभी लेन-देन','All categories':'सभी श्रेणियाँ','All payment methods':'सभी भुगतान विधियाँ','Filter tags (all, comma-separated)':'टैग फ़िल्टर (अल्पविराम से अलग)','From date (India)':'आरंभ तारीख (भारत)','To date (India)':'अंतिम तारीख (भारत)','Sort transactions':'लेन-देन क्रमबद्ध करें','Date: newest first':'तारीख: सबसे नया पहले','Date: oldest first':'तारीख: सबसे पुराना पहले','Clear filters':'फ़िल्टर हटाएँ',
 'Add your first income or expense to get started.':'शुरू करने के लिए अपनी पहली आय या खर्च जोड़ें।','No transactions match':'कोई लेन-देन मेल नहीं खाता','Try changing the search or filters.':'खोज या फ़िल्टर बदलकर देखें।','Net expenditure after refunds':'वापसी के बाद शुद्ध खर्च','Your everyday money':'आपके रोज़मर्रा के पैसे','Savings goals':'बचत के लक्ष्य','Spending limits':'खर्च की सीमाएँ','Create your first savings goal or spending limit.':'अपना पहला बचत लक्ष्य या खर्च सीमा बनाएँ।',
 'Food & Drink':'खाना और पेय',Groceries:'किराना',Transport:'परिवहन','Bills & Utilities':'बिल और सेवाएँ',Shopping:'खरीदारी',Health:'स्वास्थ्य',Entertainment:'मनोरंजन',Education:'शिक्षा',Travel:'यात्रा',Salary:'वेतन',
 'Notifications, {count} unread':'सूचनाएँ, {count} अपठित','Weeks start {day}':'सप्ताह {day} से शुरू',
 'Personalization and accessibility':'निजीकरण और सुगम्यता','Alias':'उपनाम',
 'Week start applies to dashboard reporting. Existing budget start dates, end dates and rollover periods stay as saved.':'सप्ताह का पहला दिन डैशबोर्ड रिपोर्ट पर लागू होता है। मौजूदा बजट की आरंभ और अंत तारीखें तथा रोलओवर अवधि नहीं बदलतीं।',
 'Your device’s reduced-motion setting is always respected.':'आपके डिवाइस की कम गतिविधि वाली सेटिंग हमेशा लागू रहती है।',
 'Match an exact description, such as Office chai or Daily auto. Aliases fill proposal defaults only; stated amounts and payment methods take priority. Review before saving.':'Office chai या Daily auto जैसे सटीक विवरण का उपयोग करें। उपनाम प्रस्ताव के डिफ़ॉल्ट भरते हैं; बोली गई राशि और भुगतान विधि को प्राथमिकता मिलती है। सहेजने से पहले जाँचें।',
 "System follows your device's light or dark appearance.":'सिस्टम आपके डिवाइस के हल्के या गहरे रूप का अनुसरण करता है।',
 'Make FinTrk yours':'FinTrk को अपना बनाएँ','View All':'सभी देखें','A voice-first personal finance assistant built for India.':'भारत के लिए बनाया गया वॉइस-आधारित व्यक्तिगत वित्त सहायक।',
 'Type':'प्रकार','Date and time':'तारीख और समय','Search transactions':'लेन-देन खोजें','Search':'खोजें','Filter transactions':'लेन-देन फ़िल्टर करें',
})
Object.assign(mr,{
 'Search description, category or merchant':'वर्णन, श्रेणी किंवा व्यापारी शोधा','Category filter':'श्रेणी गाळणी','Payment method filter':'देयक पद्धत गाळणी','All transactions':'सर्व व्यवहार','All categories':'सर्व श्रेणी','All payment methods':'सर्व देयक पद्धती','Filter tags (all, comma-separated)':'टॅग गाळणी (स्वल्पविरामाने वेगळे)','From date (India)':'सुरुवातीची तारीख (भारत)','To date (India)':'शेवटची तारीख (भारत)','Sort transactions':'व्यवहारांचा क्रम','Date: newest first':'तारीख: नवीन आधी','Date: oldest first':'तारीख: जुने आधी','Clear filters':'गाळणी काढा',
 'Add your first income or expense to get started.':'सुरुवात करण्यासाठी पहिले उत्पन्न किंवा खर्च जोडा.','No transactions match':'जुळणारे व्यवहार नाहीत','Try changing the search or filters.':'शोध किंवा गाळणी बदलून पाहा.','Net expenditure after refunds':'परताव्यानंतर निव्वळ खर्च','Your everyday money':'तुमचे रोजचे पैसे','Savings goals':'बचतीची ध्येये','Spending limits':'खर्च मर्यादा','Create your first savings goal or spending limit.':'तुमचे पहिले बचतीचे ध्येय किंवा खर्च मर्यादा तयार करा.',
 'Food & Drink':'खाणे आणि पेय',Groceries:'किराणा',Transport:'वाहतूक','Bills & Utilities':'बिले आणि सेवा',Shopping:'खरेदी',Health:'आरोग्य',Entertainment:'मनोरंजन',Education:'शिक्षण',Travel:'प्रवास',Salary:'पगार',
 'Notifications, {count} unread':'सूचना, {count} न वाचलेल्या','Weeks start {day}':'आठवडा {day}पासून सुरू',
 'Personalization and accessibility':'वैयक्तिकरण आणि सुलभता','Alias':'टोपणनाव',
 'Week start applies to dashboard reporting. Existing budget start dates, end dates and rollover periods stay as saved.':'आठवड्याचा पहिला दिवस डॅशबोर्ड अहवालांसाठी लागू होतो. विद्यमान बजेटच्या सुरुवातीच्या व शेवटच्या तारखा आणि रोलओव्हर कालावधी बदलत नाहीत.',
 'Your device’s reduced-motion setting is always respected.':'तुमच्या उपकरणाची हालचाल कमी करण्याची सेटिंग नेहमी लागू होते.',
 'Match an exact description, such as Office chai or Daily auto. Aliases fill proposal defaults only; stated amounts and payment methods take priority. Review before saving.':'Office chai किंवा Daily auto सारखे अचूक वर्णन वापरा. टोपणनावे प्रस्तावातील पूर्वनिर्धारित मूल्ये भरतात; सांगितलेली रक्कम व देयक पद्धतीला प्राधान्य मिळते. जतन करण्यापूर्वी तपासा.',
 "System follows your device's light or dark appearance.":'प्रणाली तुमच्या उपकरणाच्या फिकट किंवा गडद देखाव्याचे अनुसरण करते.',
 'Make FinTrk yours':'FinTrk तुमच्या पद्धतीने वापरा','View All':'सर्व पाहा','A voice-first personal finance assistant built for India.':'भारतासाठी बनवलेला आवाजावर आधारित वैयक्तिक आर्थिक सहाय्यक.',
 'Type':'प्रकार','Date and time':'तारीख आणि वेळ','Search transactions':'व्यवहार शोधा','Search':'शोधा','Filter transactions':'व्यवहार गाळा',
})
export const catalogs:Record<string,Record<string,string>>={en:{},hi,mr}
export function translate(key:string,locale:string,values:Record<string,string|number>={}){
 const catalog=Object.hasOwn(catalogs,locale)?catalogs[locale]:undefined
 const translated=catalog&&Object.hasOwn(catalog,key.trim())?catalog[key.trim()]:undefined
 const template=translated===undefined?key:(key.match(/^\s*/)?.[0]??'')+translated+(key.match(/\s*$/)?.[0]??'')
 return template.replace(/\{(\w+)\}/g,(match,name)=>Object.hasOwn(values,name)?String(values[name]):match)
}
export function t(key:string|number,values?:Record<string,string|number>){return translate(String(key),getPersonalization().interfaceLanguage,values)}
