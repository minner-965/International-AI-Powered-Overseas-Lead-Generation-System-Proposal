// 名片识别 parser: OCR text of realistic cards -> fields. Pure, no network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {countryFromDomain,countryInText,isFreeMailDomain,normalizeLine,parseBusinessCard} from '../src/companies/cardParser.js';

const value=field=>field?.value??null;
const phones=result=>result.phones.map(phone=>phone.value);

test('English card from Dubai with a Chinese line: company, person, title, numbers, web, address, country', () => {
  const card=parseBusinessCard(`Lumen Home Textiles Trading LLC
深圳 明光 家 纺 有 限 公司
SaraAl Mansouri
Purchasing Manager
Mob: +971 50 123 4567
Tel: +971 4 321 7788
E-mail: sara.mansouri@lumenhome.ae
Web: www.lumenhome.ae
Add.: Office 1204, Al Quoz Industrial Area 3, Dubai, UAE`);
  assert.equal(value(card.company_name),'Lumen Home Textiles Trading LLC');
  assert.deepEqual(card.other_company_names,['深圳明光家纺有限公司']);
  assert.equal(value(card.person_name),'Sara Al Mansouri');
  assert.equal(value(card.title),'Purchasing Manager');
  assert.deepEqual(card.emails.map(email=>email.value),['sara.mansouri@lumenhome.ae']);
  assert.deepEqual(phones(card),['+971501234567','+97143217788']);
  assert.equal(card.phones[0].kind,'mobile');
  assert.equal(value(card.website),'www.lumenhome.ae');
  assert.equal(card.website.source,'card');
  assert.equal(value(card.address),'Office 1204, Al Quoz Industrial Area 3, Dubai, UAE');
  assert.deepEqual(card.country_code,{value:'AE',confidence:0.85,source:'phone'});
  for(const field of [card.company_name,card.person_name,card.title,card.website,card.address,...card.emails,...card.phones])
    assert.ok(field.confidence>0&&field.confidence<=1);
});

test('Chinese card: spaced characters joined, name + title, CN numbers without +86, website from the mailbox', () => {
  const card=parseBusinessCard(`广州 市 华 美 服饰 有限 公司
张 伟
采购 经理
手机 : 138 0013 8000
电话 : 020-8765 4321
邮箱 : zhangwei@huamei-fashion.cn
地址 : 广州 市 天河 区 体育 西路 123 号 华 美 大厦 15 楼`);
  assert.equal(value(card.company_name),'广州市华美服饰有限公司');
  assert.equal(value(card.person_name),'张伟');
  assert.equal(value(card.title),'采购经理');
  assert.deepEqual(phones(card),['+8613800138000','+862087654321']);
  assert.equal(card.phones[0].kind,'mobile');
  assert.deepEqual(card.website,{value:'huamei-fashion.cn',domain:'huamei-fashion.cn',confidence:0.7,source:'email'});
  assert.equal(value(card.address),'广州市天河区体育西路123号华美大厦15楼');
  assert.equal(value(card.country_code),'CN');
});

test('Chinese name and title on one line in either order', () => {
  assert.deepEqual([value(parseBusinessCard('张伟采购经理').person_name),value(parseBusinessCard('张伟采购经理').title)],['张伟','采购经理']);
  const reversed=parseBusinessCard('深圳市宏达贸易有限公司\n总经理 李 娜\n手机：13912345678');
  assert.equal(value(reversed.person_name),'李娜');
  assert.equal(value(reversed.title),'总经理');
  assert.deepEqual(phones(reversed),['+8613912345678']);
});

test('Mexico card: S.A. de C.V., spaced e-mail repaired, national numbers with the address country', () => {
  const card=parseBusinessCard(`Comercializadora Textil del Norte S.A. de C.V.
Lic. Carlos Hernández Ruiz
Gerente de Compras
Cel. 55 1234 5678
Tel. (81) 8123 4567
carlos.hernandez @ textilnorte . com . mx
Av. Constitución 450, Col. Centro, Monterrey, N.L., México`);
  assert.equal(value(card.company_name),'Comercializadora Textil del Norte S.A. de C.V.');
  assert.equal(value(card.person_name),'Carlos Hernández Ruiz');
  assert.equal(value(card.title),'Gerente de Compras');
  assert.deepEqual(card.emails.map(email=>email.value),['carlos.hernandez@textilnorte.com.mx']);
  assert.ok(card.emails[0].confidence<0.95,'a repaired address has a lower confidence');
  assert.deepEqual(phones(card),['+525512345678','+528181234567']);
  assert.equal(card.phones[0].kind,'mobile');
  assert.equal(value(card.website),'textilnorte.com.mx');
  assert.equal(value(card.country_code),'MX');
  assert.match(value(card.address),/Monterrey/);
});

test('Brazil card with a Gmail address: no website from the free mailbox, CNPJ is not a phone', () => {
  const card=parseBusinessCard(`Ana Paula Souza
Compradora
Moda Bella Comércio de Roupas Ltda
WhatsApp: +55 11 98765-4321
anapaula.modabella@gmail.com
Rua Augusta, 1500 - Consolação, São Paulo - SP, 01304-001
CNPJ: 12.345.678/0001-90`);
  assert.equal(value(card.company_name),'Moda Bella Comércio de Roupas Ltda');
  assert.equal(value(card.person_name),'Ana Paula Souza');
  assert.equal(value(card.title),'Compradora');
  assert.deepEqual(phones(card),['+5511987654321']);
  assert.equal(card.phones[0].kind,'mobile');
  assert.equal(card.website,null);
  assert.equal(value(card.country_code),'BR');
  assert.match(value(card.address),/Rua Augusta, 1500/);
  assert.ok(card.unused_lines.includes('CNPJ: 12.345.678/0001-90'));
});

test('Saudi card: O read for 0 in the mobile, fax kept apart, Est. company, country SA', () => {
  const card=parseBusinessCard(`AL NOOR TRADING EST.
Mohammed Al-Qahtani
General Manager
M: +966 5O 123 4567  F: +966 11 465 7788
info@alnoor-trading.com.sa
P.O. Box 12345, Riyadh 11564, Saudi Arabia`);
  assert.equal(value(card.company_name),'AL NOOR TRADING EST.');
  assert.equal(value(card.person_name),'Mohammed Al-Qahtani');
  assert.deepEqual(card.phones.map(phone=>[phone.value,phone.kind]),[['+966501234567','mobile'],['+966114657788','fax']]);
  assert.ok(card.phones[0].confidence<card.phones[1].confidence,'a repaired number is less certain');
  assert.equal(value(card.website),'alnoor-trading.com.sa');
  assert.equal(value(card.country_code),'SA');
  assert.equal(value(card.address),'P.O. Box 12345, Riyadh 11564, Saudi Arabia');
});

test('UAE number without country code uses the chosen market; Hotmail gives no website', () => {
  const card=parseBusinessCard(`Fatima Khan
Buyer
M: 05O l23 4567
fatima.khan@hotmail.com`,{defaultCountry:'AE'});
  assert.equal(value(card.person_name),'Fatima Khan');
  assert.deepEqual(phones(card),['+971501234567']);
  assert.equal(card.phones[0].country_code,'AE');
  assert.equal(card.website,null);
  assert.equal(card.country_code,null,'the market the user chose is not reported back as a guess');
});

test('UK card: bare domain line is the website, "& Co" company, Tel without colon', () => {
  const card=parseBusinessCard(`John Smith
Sales Director
Smith & Co
T +44 20 7946 0958
john@smithco.co.uk
smithco.co.uk`);
  assert.equal(value(card.company_name),'Smith & Co');
  assert.equal(value(card.website),'smithco.co.uk');
  assert.deepEqual(phones(card),['+442079460958']);
  assert.equal(value(card.country_code),'GB');
});

test('Noisy OCR: full-width characters, (at), comma in the domain, spaces in www, l for 1', () => {
  const card=parseBusinessCard(`ＢＲＩＧＨＴ ＳＴＡＲ ＧＡＲＭＥＮＴＳ ＬＴＤ
Ｍｒ. David Chen
Export Manager
Ｔｅｌ：＋８５２ ２１２３ ４５６７
Email: david (at) brightstar-hk,com
www brightstar-hk . com
Flat B, 8/F, Tower 2, 33 Canton Road, Kowloon, Hong Kong`);
  assert.equal(value(card.company_name),'BRIGHT STAR GARMENTS LTD');
  assert.equal(value(card.person_name),'David Chen');
  assert.equal(value(card.title),'Export Manager');
  assert.deepEqual(card.emails.map(email=>email.value),['david@brightstar-hk.com']);
  assert.deepEqual(phones(card),['+85221234567']);
  assert.equal(value(card.website),'www.brightstar-hk.com');
  assert.equal(value(card.country_code),'HK');
});

test('Blurred photo OCR: lost dot before the ending, space after a dot, typo in a label', () => {
  const card=parseBusinessCard(`Lumen Home Textiles Trading LLC
Sara Aj Mansour
Purchasing Manager
Mob: +971 50 123 4567
Ter +9714 321 7788
E-mail: sara. mansouri@lumenhome ae
Web: www lumenhome. ae`);
  assert.deepEqual(card.emails.map(email=>email.value),['sara.mansouri@lumenhome.ae']);
  assert.equal(value(card.website),'www.lumenhome.ae');
  assert.deepEqual(phones(card),['+971501234567','+97143217788']);
});

test('Several numbers in one line and labels Tel/Fax/WhatsApp; duplicates removed', () => {
  const card=parseBusinessCard(`Noor Fashion FZE
Tel: +971 6 555 1234 | Fax: +971 6 555 1235
WhatsApp: +971 55 765 4321
Mobile: +971 55 765 4321
sales@noorfashion.ae`);
  assert.deepEqual(card.phones.map(phone=>[phone.value,phone.kind]),[['+97165551234','phone'],['+97165551235','fax'],['+971557654321','mobile']]);
  assert.equal(value(card.company_name),'Noor Fashion FZE');
});

test('Card without a company suffix: company found from the website name; QQ mailbox ignored for website', () => {
  const card=parseBusinessCard(`Velora
Maria Gonzalez
Owner
+34 612 345 678
maria@velora.es
www.velora.es`);
  assert.equal(value(card.company_name),'Velora');
  assert.ok(card.company_name.confidence<0.7);
  assert.equal(value(card.person_name),'Maria Gonzalez');
  assert.equal(value(card.country_code),'ES');
  const qq=parseBusinessCard('王芳\n销售经理\n邮箱：12345678@qq.com\n手机：+86 139 1234 5678');
  assert.equal(qq.website,null);
  assert.deepEqual(phones(qq),['+8613912345678']);
});

test('OCR line confidence lowers field confidence; empty input gives an empty result', () => {
  const sure=parseBusinessCard([{text:'Atlas Imports Inc.',confidence:95}]);
  const unsure=parseBusinessCard([{text:'Atlas Imports Inc.',confidence:40}]);
  assert.ok(unsure.company_name.confidence<sure.company_name.confidence);
  const empty=parseBusinessCard('');
  assert.deepEqual([empty.company_name,empty.person_name,empty.emails,empty.phones,empty.website,empty.lines],[null,null,[],[],null,[]]);
});

test('helpers: free mail, country names, country domains, line normalisation', () => {
  for(const domain of ['gmail.com','outlook.com','qq.com','163.com','yahoo.com.mx','hotmail.co.uk','icloud.com','foxmail.com'])assert.equal(isFreeMailDomain(domain),true,domain);
  assert.equal(isFreeMailDomain('lumenhome.ae'),false);
  assert.equal(countryInText('Riyadh 11564, Saudi Arabia').code,'SA');
  assert.equal(countryInText('Dubai, U.A.E').code,'AE');
  assert.equal(countryInText('São Paulo - SP').code,'BR');
  assert.equal(countryInText('深圳市南山区科技园').code,'CN');
  assert.equal(countryFromDomain('textilnorte.com.mx'),'MX');
  assert.equal(countryFromDomain('smithco.co.uk'),'GB');
  assert.equal(countryFromDomain('example.com'),null);
  assert.equal(normalizeLine('  华 美  大厦 15 楼 '),'华美大厦15楼');
});
