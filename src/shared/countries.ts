// [dialing code, display name, ISO-2 and aliases...]
// "NA" is deliberately not mapped to Namibia: in lead lists it usually means "not available".
export const COUNTRIES: string[][] = [
 ['93','Afghanistan','AF'],['355','Albania','AL'],['213','Algeria','DZ'],['376','Andorra','AD'],['244','Angola','AO'],
 ['54','Argentina','AR'],['374','Armenia','AM'],['61','Australia','AU'],['43','Austria','AT','Österreich'],['994','Azerbaijan','AZ'],
 ['973','Bahrain','BH'],['880','Bangladesh','BD'],['375','Belarus','BY'],['32','Belgium','BE'],['501','Belize','BZ'],
 ['229','Benin','BJ'],['975','Bhutan','BT'],['591','Bolivia','BO'],['387','Bosnia and Herzegovina','BA','Bosnia','BiH','Bosnia & Herzegovina'],
 ['267','Botswana','BW'],['55','Brazil','BR'],['673','Brunei','BN'],['359','Bulgaria','BG'],['226','Burkina Faso','BF'],
 ['257','Burundi','BI'],['855','Cambodia','KH'],['237','Cameroon','CM'],['1','Canada','CA'],['238','Cape Verde','CV','Cabo Verde'],
 ['236','Central African Republic','CF'],['235','Chad','TD'],['56','Chile','CL'],['86','China','CN'],['57','Colombia','CO'],
 ['269','Comoros','KM'],['242','Republic of the Congo','CG','Congo'],['243','DR Congo','CD','Democratic Republic of the Congo','DRC'],
 ['506','Costa Rica','CR'],['225',"Côte d'Ivoire",'CI','Ivory Coast',"Cote d'Ivoire"],['385','Croatia','HR','Hrvatska'],['53','Cuba','CU'],
 ['357','Cyprus','CY'],['420','Czechia','CZ','Czech Republic'],['45','Denmark','DK'],['253','Djibouti','DJ'],
 ['1','Dominican Republic','DO'],['593','Ecuador','EC'],['20','Egypt','EG'],['503','El Salvador','SV'],['240','Equatorial Guinea','GQ'],
 ['291','Eritrea','ER'],['372','Estonia','EE'],['268','Eswatini','SZ','Swaziland'],['251','Ethiopia','ET'],['679','Fiji','FJ'],
 ['358','Finland','FI'],['33','France','FR'],['241','Gabon','GA'],['220','Gambia','GM'],['995','Georgia','GE'],
 ['49','Germany','DE','Deutschland'],['233','Ghana','GH'],['350','Gibraltar','GI'],['30','Greece','GR','Hellas'],['299','Greenland','GL'],
 ['502','Guatemala','GT'],['224','Guinea','GN'],['592','Guyana','GY'],['509','Haiti','HT'],['504','Honduras','HN'],
 ['852','Hong Kong','HK'],['36','Hungary','HU'],['354','Iceland','IS'],['91','India','IN'],['62','Indonesia','ID'],
 ['98','Iran','IR'],['964','Iraq','IQ'],['353','Ireland','IE'],['972','Israel','IL'],['39','Italy','IT','Italia'],
 ['1','Jamaica','JM'],['81','Japan','JP'],['962','Jordan','JO'],['7','Kazakhstan','KZ'],['254','Kenya','KE'],
 ['383','Kosovo','XK'],['965','Kuwait','KW'],['996','Kyrgyzstan','KG'],['856','Laos','LA'],['371','Latvia','LV'],
 ['961','Lebanon','LB'],['266','Lesotho','LS'],['231','Liberia','LR'],['218','Libya','LY'],['423','Liechtenstein','LI'],
 ['370','Lithuania','LT'],['352','Luxembourg','LU'],['853','Macau','MO','Macao'],['261','Madagascar','MG'],['265','Malawi','MW'],
 ['60','Malaysia','MY'],['960','Maldives','MV'],['223','Mali','ML'],['356','Malta','MT'],['222','Mauritania','MR'],
 ['230','Mauritius','MU'],['52','Mexico','MX'],['373','Moldova','MD'],['377','Monaco','MC'],['976','Mongolia','MN'],
 ['382','Montenegro','ME','Crna Gora'],['212','Morocco','MA'],['258','Mozambique','MZ'],['95','Myanmar','MM','Burma'],['264','Namibia'],
 ['977','Nepal','NP'],['31','Netherlands','NL','Holland','The Netherlands'],['64','New Zealand','NZ'],['505','Nicaragua','NI'],['227','Niger','NE'],
 ['234','Nigeria','NG'],['850','North Korea','KP'],['389','North Macedonia','MK','Macedonia','Republic of North Macedonia'],['47','Norway','NO'],['968','Oman','OM'],
 ['92','Pakistan','PK'],['970','Palestine','PS'],['507','Panama','PA'],['675','Papua New Guinea','PG'],['595','Paraguay','PY'],
 ['51','Peru','PE'],['63','Philippines','PH'],['48','Poland','PL','Polska'],['351','Portugal','PT'],['1','Puerto Rico','PR'],
 ['974','Qatar','QA'],['40','Romania','RO'],['7','Russia','RU','Russian Federation'],['250','Rwanda','RW'],['378','San Marino','SM'],
 ['966','Saudi Arabia','SA','KSA'],['221','Senegal','SN'],['381','Serbia','RS','Srbija'],['248','Seychelles','SC'],['232','Sierra Leone','SL'],
 ['65','Singapore','SG'],['421','Slovakia','SK'],['386','Slovenia','SI'],['252','Somalia','SO'],['27','South Africa','ZA'],
 ['82','South Korea','KR','Korea','Republic of Korea'],['211','South Sudan','SS'],['34','Spain','ES','España','Espana'],['94','Sri Lanka','LK'],['249','Sudan','SD'],
 ['597','Suriname','SR'],['46','Sweden','SE'],['41','Switzerland','CH','Schweiz','Suisse'],['963','Syria','SY'],['886','Taiwan','TW'],
 ['992','Tajikistan','TJ'],['255','Tanzania','TZ'],['66','Thailand','TH'],['228','Togo','TG'],['1','Trinidad and Tobago','TT'],
 ['216','Tunisia','TN'],['90','Turkey','TR','Türkiye','Turkiye'],['993','Turkmenistan','TM'],['256','Uganda','UG'],['380','Ukraine','UA'],
 ['971','United Arab Emirates','AE','UAE','Emirates'],['44','United Kingdom','GB','UK','Great Britain','Britain','England','Scotland','Wales','Northern Ireland'],
 ['1','United States','US','USA','United States of America','America'],['598','Uruguay','UY'],['998','Uzbekistan','UZ'],
 ['58','Venezuela','VE'],['84','Vietnam','VN','Viet Nam'],['967','Yemen','YE'],['260','Zambia','ZM'],['263','Zimbabwe','ZW'],
];
/** Lower-case, strip accents and punctuation, so "Türkiye", "turkiye" and "TURKIYE" all match. */
export const normKey = (s: unknown): string =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^the /, '')
    .trim();

const COUNTRY_INDEX = new Map<string, string>();
for (const [code, ...names] of COUNTRIES) {
  for (const n of names) if (!COUNTRY_INDEX.has(normKey(n))) COUNTRY_INDEX.set(normKey(n), code);
}

export const COUNTRY_NAMES: string[] = COUNTRIES.map((c) => c[1]);

/** Dialing code (digits only) for a country name, alias, ISO-2 code or a bare "+359". Empty when unknown. */
export function countryCode(country: unknown): string {
  if (!country) return '';
  const raw = String(country).trim();
  const m = raw.match(/^\+?(\d{1,4})$/); // a country cell that is just "+359"
  if (m) return m[1];
  return COUNTRY_INDEX.get(normKey(raw)) || '';
}
