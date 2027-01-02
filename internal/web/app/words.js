// ---------- the words the search knows ----------
//
// What visitors call something, and the words on the menus that mean it, in English, German and
// Swiss German (see search.js, which reads this). One group a line, in up to three parts:
//
//   names | also found | related
//
// Whoever searches for one of the names finds all of the names and what the second part lists; what
// the third lists comes last, as it only usually fits (a pizza has tomatoes). The words of the
// second and third part find nothing but themselves: "pasta" finds penne, "penne" no other pasta.
//
// A word is looked for anywhere in a text, so also within a German compound; _ stands for where a
// word starts or ends ("_reis" isn't in "Preis"). Names of up to four letters, and those with a -, are
// in too many other words for that: they are only found as the second part has them. A name of
// several words has _ between them. All is written as searchable in search.js writes a text.
const WORD_GROUPS = [
  'pasta noodle nudel teigwaren | spaghet penne tagliatel fusilli rigatoni linguin maccheron macaroni makkaroni magronen maggronen hornli lasagn cannellon ravioli tortell cappellacci ramen udon soba_ glasnudel japchae chow_mein pad_thai fregola | gnocch spatzl carbonara bolognes bolognais',
  'gnocchi gnocchetti',
  'alplermagronen alplermagrone alpler_magronen | magronen maggronen alpine_mac',
  'arrabbiata arrabiata',
  'dumpling dumplings gyoza momo knodel | dumpling gyoza _momo_ _momos_ knodel wonton wantan maultasch',
  'chicken_wings wings flugeli pouletflugeli | _wings flugeli',
  'bolognese bolognaise bolo | bolognes bolognais',
  'spatzli knopfli spaetzle | spatzl knopfli chopfli',
  'rice reis riz | _rice _reis reis_ risott pilaw pilaf pilau biryani sushi donburi gyudon nasi_ | bibimbap curry',
  'risotto',
  'potato kartoffel herdapfel erdapfel hardopfel harddopfel | fries frites pommes rosti_ _rosti wedges gschwellti patat stampf mashed_potato krokett croquette | gnocch raclette',
  'sweet_potato susskartoffel batate',
  'fries frites pommes pommes_frites french_fries | _fries _pommes frites | wedges kartoffelecken kartoffelspalten',
  'mashed_potato kartoffelstock kartoffelpuree stocki | stampf mashed kartoffelstock',
  'rosti roschti',
  'polenta | polenta bramata',
  'couscous',
  'bulgur',
  'quinoa',
  'bread brot | _bread_ flatbread _brot brot_ brotli brioche baguette focaccia _naan _pita ciabatta toast_',
  'burger hamburger',
  'sandwich | panini baguette _pinsa',
  'wrap burrito tortilla | _wrap_ _wraps_ burrito tortilla durum',
  'pizza pinsa | pizza pinsa flammkuchen',
  'soup suppe sick krank erkaltet erkaltung | _soup suppe bouillon minestrone chowder gazpacho laksa | ramen eintopf',
  'stew eintopf ragout gulasch goulash | _stew stifado tajine stroganoff bourguignon jjigae voressen chili_con',
  'salad salat | salad salat _slaw coleslaw',
  'bowl | _bowl bowl_ bibimbap donburi poke_',
  'curry | curry massaman panaeng panang tikka masala korma_ vindaloo jalfrezi | tandoori _dal_ daal',
  '-sushi | sushi_', // the rice alone isn't one, see textFor
  'sushi_rice sushi_reis | sushirice sushireis',
  'gratin auflauf casserole uberbacken | gratin auflauf casserole uberbacken | lasagn moussaka cannellon',
  'chicken poulet huhn huhner huhnchen hahnchen guggeli hendl | chicken poulet huhn huhner hahnchen guggeli pollo_ coq_ karaage | geflugel',
  'turkey truthahn trute truten pute | turkey truthahn trute',
  'poultry geflugel bird | poultry geflugel chicken poulet huhn hahnchen turkey truthahn trute _ente_ _enten _duck_ pollo_',
  'duck ente | _duck_ _ente_ _enten',
  'beef rind rindfleisch rinds cow kuh ox | _beef beefsteak beefburger _rind siedfleisch bourguignon entrecote | gyudon bolognes bolognais hacksteak',
  'pork schwein schweinefleisch pig piggy | _pork schwein speck bacon_ schinken _ham_ chorizo salami | carbonara cipollata wienerli',
  'veal kalb kalbfleisch calf | _veal _kalb',
  'lamb lamm lammfleisch -sheep -schaf mutton | _lamb_ _lamm_ _lamms lammf lammr _mutton',
  'game venison deer wild hirsch reh | venison hirsch _reh_ rehpf rehsch rehr wildschwein wildpf wildra',
  'bacon speck | bacon speck pancetta lardons',
  'ham schinken | _ham_ schinken prosciutto | cordon_bleu',
  'salami pepperoni | salami pepperoni_',
  'sausage wurst wurstli bratwurst | sausage wurst wurstli wienerli cipollata luganega chorizo salsiccia merguez cervelat lyoner grillschnecke frankfurter',
  'steak | steak entrecote',
  'mince hackfleisch gehacktes ghackets | _minced hack_ _hack gehackt ghackets hackets rindshack | bolognes bolognais meatball meatloaf',
  'meatball hackballchen fleischballchen | meatball ballchen chuegeli polpett kofte hacktatschli | frikadell',
  'geschnetzeltes gschnetzeltes gschnatzlets gschnetzlets zurcher_geschnetzeltes zuri_geschnetzeltes | geschnetzelt gschnetzelt gschnatzlet',
  'schnitzel | schnitzel escalope cutlet katsu | cordon_bleu piccata',
  'cordon_bleu',
  'kebab doner kebap | kebab kebap doner donner durum shawarma gyros',
  'gyros | gyros souvlaki',
  'bbq grill grilled barbecue gegrillt grilliert | _bbq _grill gegrill barbecue',
  'baked gebacken al_forno | _baked gebacken uberbacken gratin',
  'fried frittiert paniert breaded | _fried frittiert paniert breaded batter bierteig schnitzel nuggets tempura knusperli karaage katsu | cordon_bleu _fries frites',
  'crispy knusprig crunchy | crispy crunchy knusp',
  'fish fisch pesce | _fish _fisch fisch_ salmon lachs _tuna thunfisch _thon_ dorade dorsch kabeljau _cod_ seelachs pollock _egli _perch forelle trout zander pangasius | sushi_',
  'fish_and_chips | fischknusperli fish_sticks fish_fingers fischstabchen schlemmerfilet | _fish _fisch',
  'fish_sticks fish_fingers fischstabchen fischknusperli',
  'salmon -lachs | _lachs',
  'tuna thunfisch thon | _tuna thunfisch _thon_',
  'seafood meeresfruchte shellfish | seafood meeresfr shrimp prawn crevett garnele scampi calamari muschel mussel',
  'crab krabbe krebs | _crab_ _crabs krabbe surimi',
  'shrimp prawn crevette garnele crevetten | shrimp prawn crevett garnele scampi _ebi_',
  'tomato tomate pomodoro | tomat pomodoro cocktailsauce | pizza bolognes bolognais lasagn ratatouille napoli marinara arrabbiata arrabiata caprese peperonata shakshuka bruschetta amatriciana sorentina moussaka',
  'mushroom pilz funghi schwammli schwammerl | mushroom pilz funghi champignon porcini shiitake seitling shimeji schwammli chanterelle pfifferling | stroganoff',
  'onion zwiebel | onion zwiebel cipollott cipolott',
  'garlic knoblauch | garlic knoblauch | aioli tzatziki',
  'bell_pepper peperoni paprika | bell_pepper peppers peperoni paprika peperonata | ratatouille',
  'zucchini zucchetti courgette | zucchini zucchetti courgette | ratatouille',
  'eggplant aubergine melanzane | eggplant aubergin melanzan | ratatouille moussaka caponata',
  'carrot karotte rubli mohre | carrot karott rubli mohre',
  'spinach spinat | spinach spinat palak | florentin',
  'cauliflower blumenkohl | cauliflower blumenkohl gobi_',
  'broccoli brokkoli',
  'cabbage kabis kohl -kraut | cabbage kabis chabis _kohl_ weisskohl rotkohl chinakohl grunkohl federkohl sauerkraut rotkraut krautsalat _wirz_ _wirz savoy _kale_ kimchi _slaw coleslaw pak_choi',
  'kale federkohl grunkohl | _kale_ federkohl grunkohl',
  'pumpkin kurbis squash',
  'corn mais | _corn_ sweetcorn _mais | polenta',
  'bean bohne beans | _bean bohne edamame | chili_con hulsenfr',
  'lentil linse linsen dal daal dhal | lentil linsen _dal_ _daal dhal_',
  'chickpea kichererbse | chickpea kichererbs hummus falafel',
  'pea -erbse peas -erbsen | gelberbs _pea_ _peas_ _erbs _kefen',
  'legume hulsenfruchte | legume hulsenfr lentil linsen _dal_ _daal chickpea kichererbs _bean bohne _peas_ _erbs',
  'asparagus spargel',
  'beetroot rande randen beet rote_beete rote_bete rote_ruben | beetroot _rande',
  'fennel fenchel',
  'leek -lauch | _leek _lauch',
  'cucumber gurke | cucumber gurke | tzatziki raita',
  'avocado guacamole',
  'celery sellerie',
  'brussels_sprouts rosenkohl',
  'vegetable gemuse veggies | vegetable gemuse verdur | ratatouille',
  'tofu | _tofu tofu_',
  'tempeh',
  'seitan saitan | seitan saitan',
  'planted plant_based fleischersatz pflanzlich meat_alternative vegan_meat veganes_fleisch vegi_fleisch | _planted plant_based plantbased pflanz quorn seitan saitan sojagehackt veganes_hack | tofu_',
  'egg ei eier | _egg_ _eggs_ _ei_ _eier_ spiegelei omelet frittata ruhrei _onsen | carbonara shakshuka',
  'omelette omelet',
  'cheese kase chas | cheese _kase kase_ kases mozzarella parmesan _feta_ gruyere greyerzer emmental raclette ricotta gorgonzola camembert _brie_ burrat bufala cheddar halloumi paneer padano mascarpone fondue sbrinz alpler hartkase | pizza pinsa lasagn cordon_bleu gratin carbonara caprese',
  'cream creamy cremig rahm rahmig sahne | _cream_ creamy rahm sahne | stroganoff carbonara',
  'nut nuss nusse nuts | _nut_ nuts_ nuss almond mandel cashew hazelnut pistaz pistach pecan | satay pesto',
  'peanut erdnuss | peanut erdnuss | satay',
  'almond mandel',
  'cashew',
  'walnut baumnuss',
  'hazelnut haselnuss',
  'coconut kokosnuss kokos',
  'lemon zitrone | lemon zitron limone | piccata',
  'lime limette',
  'ginger ingwer',
  'basil basilikum | _basil | pesto caprese',
  'coriander cilantro koriander',
  'parsley petersilie peterli | parsley petersil peterli',
  'mint minze minz | _mint_ _minz pfefferminz peppermint',
  'rosemary rosmarin',
  'thyme thymian',
  'sage salbei | _sage_ salbei | saltimbocca',
  'horseradish meerrettich',
  'mustard senf | mustard _senf',
  'honey honig',
  'sesame sesam',
  'soy soja soya | _soy _soja',
  'yogurt joghurt jogurt | yogurt joghurt jogurt | tzatziki raita',
  '-apple -apfel | _apple _apfel',
  'orange',
  '-mango | _mango_ _mangos_ mangochut',
  'cranberry preiselbeere | cranberr preiselbeer',
  'chestnut marroni kastanie',
  'truffle truffel',
  'pesto',
  'sweet_sour sweet_and_sour suss_saur suss_saures | sweet_sour sweet_and_sour suss_saur',
  'wine wein | _wine_ _wein_ _weins weisswein rotwein',
  '-fruit -frucht -fruchte obst | _fruit _frucht _obst',
  'dessert nachtisch nachspeise dolce -sweet -suss -sweets something_sweet etwas_susses susses | dessert mousse kuchen _cake_ tiramisu panna_cotta glace schokolad chocolate cookie pudding lackerli kaiserschmarr',
  'chocolate schokolade schoggi | chocolate schokolad schoggi',
  'asian asiatisch asia | _asia _wok thai_ _thai satay teriyaki ramen udon sushi bibimbap korea korla japan chines szechuan vietnam indones dumpling gyoza miso_ kimchi bulgogi gochujang tandoori massaman panaeng panang nasi_ bami_ laksa dim_sum donburi gyudon tonkatsu katsu karaage japchae jjigae tantanmen samosa masala _naan_ yakitori _pho_ mandalay | curry edamame tofu_ sojasauce',
  'indian indisch | _india indisch masala tandoori tikka _naan_ paneer biryani palak gobi_ aloo samosa papadam raita _daal _dal_ korma_ vindaloo madras chaat bhuna jeera | curry',
  'thai thailandisch thailand | _thai massaman panaeng panang pad_thai satay tom_yum tom_kha prik_ | curry',
  'chinese chinesisch -china | _chines szechuan chow_mein kung_pao hoisin dim_sum | _wok',
  'japanese japanisch japan | japan ramen udon teriyaki sushi miso_ donburi gyudon tonkatsu katsu karaage tempura furikake shoyu tantanmen yakitori onsen',
  'korean koreanisch korea | korea bibimbap kimchi bulgogi gochujang japchae jjigae ssamjang',
  'vietnamese vietnamesisch vietnam | vietnam _pho_ banh_',
  'italian italienisch italien | _ital pasta pizza pinsa risott lasagn gnocch spaghet penne tagliatel fusilli rigatoni linguin bolognes bolognais carbonara polenta napoli caprese pesto parmigiana melanzan saltimbocca ossobuco focaccia arrabbiata arrabiata cannellon ravioli tortell cappellacci minestrone caponata piccata',
  'mexican mexikanisch mexico mexiko tex_mex | _mexic mexikan _tex_mex texmex burrito _taco_ _tacos nacho quesadilla fajita enchilada guacamole chili_con jalapen | tortilla',
  'greek griechisch griechenland | _greek griech gyros tzatziki souvlaki moussaka stifado | _feta_',
  'turkish turkisch | turkish turkisch doner adana lahmacun kofte | kebab',
  'oriental orientalisch arabic arabisch middle_eastern | orient_ oriental arabi falafel hummus tahini ras_el harissa marrak shakshuka tajine | couscous bulgur kebab',
  'swiss schweizerisch schweizer | _swiss _schweizer rosti_ _rosti raclette fondue magronen maggronen alpler _zuri_ zurcher walliser capuns papet',
  'american amerikanisch | burger _bbq pulled_ mac_cheese hot_dog buffalo cowboy | _fries coleslaw nuggets',
  '-french franzosisch | ratatouille bourguignon quiche coq_au bordolaise _crepe | gratin',
  'hungarian ungarisch | hungar ungar gulasch goulash szeged',
  'spicy scharf pikant feurig | spicy scharf pikant chili chilli jalapen sriracha harissa arrabbiata arrabiata vindaloo gochujang szechuan sambal madras tantanmen | kimchi tandoori curry',
  'mediterranean mediterran mediterranes mediterrane | mediterran ratatouille caponata peperonata tzatziki moussaka | _feta_ couscous olive',
  'chili chilli chile',
  'comfort_food soulfood soul_food hausmannskost gutburgerlich traditional traditionell home_cooking wie_bei_oma wie_zuhause grandma grandmas oma omas | lasagn burger kartoffelstock mac_cheese macaroni magronen maggronen gulasch goulash schnitzel hackbraten meatloaf rosti_ _rosti raclette fondue gratin eintopf spatzl hornli cordon_bleu carbonara bolognes bolognais pizza',
];

// What a search can ask of a dish's values (see GOALS in base.js). A wish has _ between its words.
const WISHES = {
  lessEnergy: 'cutting cut lose_weight losing_weight abnehmen diat small_meal small_portion kleine_portion kleiner_hunger wenig_hunger not_hungry not_so_hungry not_very_hungry not_that_hungry nicht_hungrig nicht_so_hungrig nicht_viel_hunger light lighter light_meal light_food not_heavy not_so_heavy not_too_heavy diet leicht leichte leichtes leichter leichten nicht_schwer nicht_so_schwer nicht_zu_schwer nod_schwer nod_so_schwer nod_z_schwer healthy gesund gesundes gesunde',
  moreEnergy: 'bulking bulk zunehmen big_meal large_meal hungry very_hungry so_hungry really_hungry starving hunger hungrig grosser_hunger grossen_hunger viel_hunger huere_hunger filling big_portion large_portion grosse_portion something_big sattigend sattigendes sattmacher macht_satt satt_werden big_portions riesenhunger riesen_hunger heavy heavier heavy_meal heavy_food hearty rich substantial schwer schwere schweres deftig deftige deftiges wahrschaft wahrschafts',
  protein: 'best_protein max_protein maximum_protein best_protein_per_franc most_protein_per_franc protein_per_franc protein_per_chf meistes_protein_pro_franken protein_pro_franken eiweiss_pro_franken protein proteins eiweiss eiweisse gym workout after_the_gym nach_dem_training nach_dem_sport muskelaufbau postworkout post_workout workout_food gym_food gains',
  fat: 'lean not_fatty not_so_fatty not_too_fatty less_fatty not_greasy not_so_greasy not_too_greasy less_greasy nicht_fettig nicht_so_fettig nicht_zu_fettig weniger_fettig',
  moreFat: 'fat fatty fett fettig greasy hungover hangover kater verkatert',
  carbs: 'keto',
  moreCarbs: 'carb carbs kohlenhydrate carb_loading',
  sugar: 'not_sweet not_so_sweet not_too_sweet less_sweet nicht_suss nicht_so_suss nicht_zu_suss weniger_suss',
  moreSugar: 'sugar sugary zucker',
  salt: 'not_salty not_so_salty not_too_salty less_salty nicht_salzig nicht_so_salzig nicht_zu_salzig weniger_salzig',
  moreSalt: 'salt salty salzig salz',
  moreFibre: 'fibre fiber ballaststoffe',
  lessSatFat: 'saturated_fat saturates gesattigte_fette',
  price: 'best_protein_per_franc most_protein_per_franc protein_per_franc protein_per_chf meistes_protein_pro_franken protein_pro_franken eiweiss_pro_franken lowest_price best_price gunstigste gunstigstes billigste billigstes broke pleite wenig_geld no_money kein_geld cheap cheaper cheapest budget low_price not_expensive billig billige billiges billiger billig_essen gunstig gunstige gunstiges gunstiger nicht_teuer preiswert affordable inexpensive monatsende end_of_month end_of_the_month',
};

// Little and much of a value: what each is as a wish, and the names of the value, each of which takes
// the place of the * below. What a name alone means is among the WISHES.
const VALUE_NAMES = [
  ['fat', 'moreFat', 'fat fats fett'],
  ['lessSatFat', '', 'saturated_fat saturated_fats saturates gesattigte_fette gesattigte_fettsauren'],
  ['carbs', 'moreCarbs', 'carb carbs carbohydrate carbohydrates kohlenhydrat kohlenhydrate'],
  ['sugar', 'moreSugar', 'sugar zucker'],
  ['salt', 'moreSalt', 'salt sodium salz'],
  ['lessFibre', 'moreFibre', 'fibre fiber ballaststoff ballaststoffe'],
  ['lessProtein', 'protein', 'protein proteins eiweiss'],
  ['lessEnergy', 'moreEnergy', 'calorie calories cal kcal kalorie kalorien'],
];
const LITTLE = 'low_* low* low_in_* lower_* lowest_* little_* less_* least_* few_* fewer_* fewest_* not_much_* not_many_* not_so_much_* not_too_much_* no_* zero_* without_* *_free *free'
  + ' wenig_* weniger_* wenigste_* wenigsten_* am_wenigsten_* nicht_viel_* nicht_viele_* nicht_so_viel_* nicht_zu_viel_* nod_viel_* nod_so_viel_* kein_* keine_* kei_* ohne_* ohni_* *arm *arme *armes *frei *freie *freies';
const MUCH = 'high_* high* high_in_* higher_* highest_* much_* many_* more_* most_* lots_of_* lot_of_* rich_in_* *_rich full_of_* extra_*'
  + ' viel_* viele_* vil_* mehr_* meiste_* meisten_* am_meisten_* *reich *reiche *reiches *haltig *haltige *haltiges';

// The diets, which the menus declare. "Meat" also finds poultry, but no vegan "meatballs".
const DIET_NAMES = {
  vegan: 'vegan vegane veganes veganer plant_only',
  vegetarian: 'vegetarian vegetarisch vegetarisches vegetarische veggie vegi veggi vegetarier no_meat without_meat meat_free meatless without_any_meat not_meat ohne_fleisch kein_fleisch keine_fleisch keinen_fleisch nicht_fleisch ohni_fleisch kei_fleisch keis_fleisch fleischlos fleischloses fleischfrei',
  meat: 'meat fleisch meaty with_meat mit_fleisch no_vegi kein_vegi keis_vegi not_vegan not_vegetarian nicht_vegan nicht_vegetarisch',
};

// Words that say nothing about a dish. Those that would leave something out aren't among them.
const FILLER_WORDS = 'a an the some something anything somewhere with and of for to in on i im i_m am is are want wanna would like id i_d love need get give eat have me my please dish dishes food meal meals menu really very so quite lots lot much'
  + ' ein eine einen einem einer eines etwas was mit und von fur zu zum im in ich hab habe hatte mochte will gerne gern lust auf bitte gericht gerichte essen speise speisen menus der die das den dem es gibt gibts irgendwas sehr richtig viel viele oppis mit em es wott han ha i gluscht bock hatt gluscht'
  + ' craving crave does do it there any can you show find looking what whats which good best tasty nice delicious now lecker leckeres gut gutes feines feins bestes jetzt suche zeig zeige findest at bei beim typisch typisches typical style'
  + ' pls plz thanks danke merci again wieder nochmal when wann where wo wohin who which welche welcher welches how wie gits git hat hats has having hesch hend kann konnen could should would will'
  + ' only just nur still noch left lieber sonst mal bisschen bitzli chli bit little idk hi hey hello hallo hoi grad warm warme warmes warms near nearby nahe yummy place people al alla la le du di con e y et canteen canteens cafeteria kantine kantinen day tag';

// When: a meal, or a day, as the visitor may name them. The weekdays go from Sunday on.
const MEAL_WORDS = {
  lunch: 'lunch lunchtime mittag mittags mittagessen zmittag',
  dinner: 'dinner supper evening abend abends abendessen nachtessen znacht',
};
const DAY_WORDS = {
  today: 'today heute hut hute',
  tomorrow: 'tomorrow morgen morn',
  weekend: 'weekend wochenende wuchenend wuchenendi',
  thisWeek: 'this_week diese_woche die_wuche',
  nextWeek: 'next_week nachste_woche nachscht_wuche',
};
const WEEKDAY_WORDS = ['sunday sonntag sunntig', 'monday montag mantig', 'tuesday dienstag zistig', 'wednesday mittwoch mittwuch', 'thursday donnerstag dunnstig', 'friday freitag fritig', 'saturday samstag samstig'];

// A search can't leave out what a dish has: the menus don't always say. So these words never guess
// (see parseSearch).
const LEAVE_OUT = 'without no not free frei ohne ohni kein keine keinen kei keis nicht nod minus except ausser sans allergy allergic allergie allergisch allergiker contain contains containing enthalt senza intolerant intolerance intoleranz unvertraglich zoliakie coeliac celiac hate hates dislike dont doesnt cant';
// So does each of these alone, whatever else is searched for: no menu says it of a dish.
const NEVER_SAID = 'halal helal kosher koscher jain zoliakie coeliac celiac fodmap histamine histaminarm histaminintoleranz allergen allergens allergene allergies allergien حلال';

// Canteens by what people call them besides their name and campus: names | the canteens' ids.
const PLACES = [
  'eth | polyterrasse archimedes clausiusbar dozentenfoyer food-and-lab polysnack tannenbar alumni-quattro-lounge food-market fusion-meal mendokoro rice-up octavo science-lounge flavour-kitchen',
  'uzh uni university universitat | uzh-untere-mensa uzh-obere-mensa uzh-platte-14 uzh-raemi-59 uzh-insieme uzh-zzm botanischer-garten uzh-mensa-irchel uzh-seerose uzh-green-kitchen-lab the-yard tierspital mensa-binzmuhle bim11 cityport',
  'polymensa poly_mensa mensa_poly | polyterrasse',
  'hg eth_main_building eth_hauptgebaude | polyterrasse dozentenfoyer polysnack',
  'dozefoyer doze_foyer | dozentenfoyer',
  'food_market | food-market',
  'food_lab | food-and-lab',
  'rice_up | rice-up',
  'honggi | alumni-quattro-lounge food-market fusion-meal mendokoro rice-up',
  'zahnmedizin zahnarzt | uzh-zzm',
  'zhdk | molki bistro-tonino',
  'hb hauptbahnhof main_station | phzh sihlhof',
  'hwz | sihlhof',
];

// Written for something else: a short form, and emoji. "wo" is short for "without" only before a word
// that is no German one, as "wo" is a German word, too; "nut mit" is the Swiss German "nüt mit".
const SHORT_FORMS = {
  schnipo: 'schnitzel pommes', 'w/o': 'without', 'any(?:thing)? but': 'without', 'everything but': 'without',
  'wo(?= (?:nuts?|peanuts?|dairy|milk|eggs?|soy|shellfish)\\b)': 'without', 'nut mit': 'without',
  '🍕': 'pizza', '🍔': 'burger', '🍟': 'fries', '🍝': 'pasta', '🍜': 'ramen', '🍚': 'rice', '🍛': 'curry', '🥗': 'salad', '🍲': 'stew', '🌶': 'spicy',
  '🍣': 'sushi', '🍤': 'shrimp', '🐟': 'fish', '🍗': 'chicken', '🐔': 'chicken', '🐄': 'beef', '🐮': 'beef', '🐷': 'pork', '🥩': 'meat', '🧀': 'cheese', '🥚': 'egg',
  '🥔': 'potato', '🍅': 'tomato', '🍄': 'mushroom', '🥕': 'carrot', '🥦': 'broccoli', '🥑': 'avocado', '🥜': 'peanut', '🌱': 'vegan', '🌯': 'wrap', '🌮': 'taco', '🥪': 'sandwich', '🍰': 'dessert', '🍫': 'chocolate',
};
