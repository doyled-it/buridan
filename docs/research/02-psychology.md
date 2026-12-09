# Psychology evidence review for the couples decision app

Prepared 2026-12-08. Scope: the eleven topics in the brief, plus other findings that should change the design. Each topic gives the evidence, a strength rating, the design implication and a recommended default. A table of the brief's claims and a reference list with links close the report.

## How this review was done, and its limits

- Sources were located with web search and checked against primary records: publisher or PubMed abstracts, DOI metadata (Crossref, OpenAlex, PubMed lookups by identifier) and open full texts where available (Masthoff 2004; de Clippel, Eliaz and Knight 2012 working paper; Barile et al. 2023; Harasymchuk et al. 2022; Clark 1985 chapter; Vohs et al. 2021).
- The shared web search budget ran out partway through. After that, verification used only direct lookups of known DOIs and PubMed IDs. A few items are therefore verified at title or abstract level only, and are flagged where used.
- Not located: a specific "Day and Impett" paper on suppression during sacrifice (Lisa Day co-authored the self-expansion work cited below; the suppression findings here come from Impett et al. 2012 and Le and Impett 2013). Also not verified: a recommender-systems paper often cited for pairwise comparisons being more stable than ratings; it is not relied on.
- Most evidence comes from WEIRD samples, students, MTurk workers or hypothetical group scenarios. No study tested an app like this one. Every design default below is an inference from adjacent evidence. They should be treated as hypotheses for the app's own evaluation, not settled facts.

Strength scale used: **strong** (multiple large or preregistered studies or meta-analyses agree), **moderate** (consistent findings from several studies or one good meta-analysis of correlational data, with open questions), **weak** (few or small studies, or indirect), **contested** (credible evidence on both sides).

---

## 1. Choice overload and "show 3 options"

### Evidence

- **Iyengar and Lepper (2000).** The famous jam field study: shoppers stopped more often at a 24-jam display than a 6-jam display (about 60% vs 40%), but far fewer of those who stopped bought jam (about 3% vs 30%), as the paper reports it. Single field site, one product category.
- **Scheibehenne, Greifeneder and Todd (2010)**, meta-analysis of 63 conditions from 50 published and unpublished experiments (N = 5,036): the mean effect of assortment size on overload was "virtually zero" with considerable variance between studies. Some studies found overload, others found none, and some found that more choice helped. The authors identified possible preconditions but "no sufficient conditions".
- **Chernev, Bockenholt and Goodman (2015)**, meta-analysis of 99 observations (N = 7,202): four moderators each reliably increased overload: higher **choice set complexity**, higher **decision task difficulty**, higher **preference uncertainty**, and a more prominent **effort-minimizing decision goal**. Once these were modeled, the overall assortment-size effect was significant, contrary to the earlier meta-analysis. Satisfaction or confidence, regret, deferral and switching were interchangeable measures of overload.
- **McShane and Bockenholt (2018)** reanalyzed the same literature with a multilevel model: overload varies substantially by outcome measure and moderator, with interactions among them. The honest summary is "conditional", not "real" or "fake".
- **Misuraca et al. (2024)**, a systematic qualitative review of 49 studies: browsing is less prone to overload than choosing; maximizers are more affected; overload was not observed when choosing for someone else; it identifies no optimal number.
- **Polman (2012)**, six studies including a field study: people choosing for themselves were less satisfied after choosing from many vs few options, but people choosing for others were more satisfied with many options (a reversal).
- **Long et al. (2024, Manufacturing and Service Operations Management)**, a field experiment with more than 1.6 million Alibaba shoppers (summarized by UCLA Anderson Review): follow-up messages showing the viewed product plus one similar alternative (2 options) drew the most clicks and purchases; 3 or 4 options gave diminishing returns, mostly because fewer people started searching at all. This is the most recent large field evidence found, and it suggests small sets can matter even at 3 to 4 items when the goal is to prompt action.

### Strength

**Contested overall; moderate for the moderators.** The average effect is near zero, but the conditions that produce overload (complex sets, hard tasks, uncertain preferences, an effort-minimizing goal) are reasonably well supported, and most of them describe this app's decision moment.

### Design implication

The decision moment in this app is close to the high-overload profile: the goal is effort-minimizing ("just pick something tonight"), categories are heterogeneous (a restaurant vs a board game is hard to compare), and two people must agree, so every extra option adds discussion. But browsing and adding to the list are a different goal (browsing), where large lists are fine. The claim "3 is optimal" is not supported; "a small set at the decision moment, unlimited browsing elsewhere" is.

When more is fine: browsing or planning; when one partner chooses on behalf of both (Polman's reversal); when filters (tags such as "tonight", "under an hour", "cheap") already narrow the set; when a partner has a clear ideal point ("I want Thai"); and for maximizers who ask for more.

When fewer than 3 may be better: tired, low-stakes, late-night decisions where any acceptable answer will do (Long et al. favored 2).

### Recommended default

Show **3 options** per decision round, chosen to differ from each other (not three near-identical pizza places), with a "deal 3 more" action rather than expanding into a long list. Keep the full list browsable and filterable at all times. In copy, justify it as "less to talk through", not as a scientific law.

---

## 2. Decision fatigue and ego depletion

### Evidence

- **Hagger et al. (2016)**, a preregistered 23-lab replication (N = 2,141): d = 0.04, 95% CI [-0.07, 0.15], against an earlier meta-analytic estimate of d = 0.62 that later work attributed largely to small-study bias.
- **Carter, Kofler, Forster and McCullough (2015)**, a series of bias-sensitive meta-analytic tests: "very little evidence that the depletion effect is a real phenomenon" with the usual lab methods.
- **Dang et al. (2021)**, a 12-lab preregistered replication of a Stroop-then-antisaccade protocol (N = 1,775): small significant effect, d = 0.10 (d = 0.16 after excluding random responders), far below the original g = 0.48.
- **Vohs et al. (2021)**, 36 labs, N = 3,531, run by proponents of the theory: confirmatory test d = 0.06, not significant; Bayesian analysis found the data 4 times more likely under the null. Exploratory full-sample d = 0.08. The effect was larger for people who reported more fatigue.
- **Inzlicht and Friese (2019)** describe ego depletion as "one of the chief victims of the replication crisis."
- **Field "decision fatigue".** The hungry-judge study (Danziger, Levav and Avnaim-Pesso 2011) was challenged on case ordering (Weinshall-Margel and Shapard 2011) and shown by simulation to be explainable as an artifact and overestimated (Glockner 2016). A large pretrial-release study found only modest pre-meal declines and no reset after meal breaks, "inconsistent with previous explanations implicating psychological depletion" (Shroff and Vamvourellis 2022). A preregistered review of clinical decision fatigue (Maier et al. 2025; 82 studies) found that only 45% of quantitative tests gave clear evidence of an effect, and that the concept is "inconsistently defined and poorly operationalised". A hospital-medicine scoping review (Perry et al. 2024) found inconsistent results from 16 mostly observational studies.
- **Better-supported framings.** Effort is experienced as a cost that people weigh against alternatives (opportunity-cost and expected-value-of-control accounts: Kurzban et al. 2013; Shenhav et al. 2017; Inzlicht and Schmeichel 2014). People avoid or defer decisions for reasons of anticipated regret and responsibility (Anderson 2003). People delegate difficult choices mainly to avoid responsibility for a wrong choice, regardless of importance or the surrogate's expertise, and offering delegation makes them less likely to walk away empty-handed (Steffel and Williams 2018). Classic claims that conflict between attractive options causes deferral (Tversky and Shafir 1992; Dhar 1997) are themselves now doubtful: 40 well-powered replications (n = 26,703) "cast doubt on the replicability" (Evangelidis, Levav and Simonson 2023).

### Strength

**Strong** that the limited-resource ego-depletion effect is small or absent in the lab. **Contested to weak** for field "decision fatigue". **Moderate** for the effort-cost, responsibility-avoidance and delegation framings.

### Design implication

"Decision fatigue" is not a defensible scientific rationale and should not appear in the app or its marketing. The app's real job, for this user group, is to lower two costs: the **effort** of generating and comparing options, and the **social risk** of stating a preference (section 4). Features justified this way (a pre-built list, structured protocols, a neutral randomizer, explicit hand-off of the choice) remain well justified. Do not build features that depend on depletion, such as "decide earlier in the day" prompts.

### Recommended default

Product language: "Skip the back-and-forth" or "Decide in under a minute", not "beat decision fatigue". Keep "You choose tonight" (explicit delegation) as a first-class action, because delegation is a well-supported way people cope with hard choices.

---

## 3. Self-expansion and novel shared activities

### Evidence

- **Reissman, Aron and Bergen (1993)**: 53 married couples randomly assigned to 1.5 hours per week of self-chosen "exciting" or "pleasant" activities, or no special activity, for 10 weeks. Exciting beat pleasant on marital satisfaction with a moderate effect; the contrast of both activity groups vs control was not significant and small. Small sample.
- **Aron et al. (2000)**: a newspaper questionnaire and a door-to-door survey found shared "exciting" activities correlated with satisfaction, mediated by boredom; three lab experiments found larger gains in experienced relationship quality after a 7-minute novel and arousing task than a mundane one, with a no-activity control. Short lab tasks, immediate outcomes.
- **Tsapelas, Aron and Orbuch (2009)**: 123 couples; boredom in year 7 predicted lower satisfaction in year 16, via reduced closeness. Correlational.
- **Coulter and Malouff (2013)**: an RCT with 101 couples; a 4-week online program encouraging 90 minutes per week of exciting shared activities raised relationship excitement, positive affect and satisfaction relative to a waitlist (intention-to-treat). Effects were reported as stable at 4 months (secondary reports; full text not reviewed).
- **Muise et al. (2019)**: three studies (dyadic daily diary, longitudinal, experimental). Self-expanding activities were linked to higher sexual desire, which was linked to higher satisfaction, and the link was not explained by positive affect, time together or closeness. In the weekend experiment (self-expansion n = 51 couples, familiar n = 65, control n = 82), only the self-expansion group showed a boost in desire, but its relationship satisfaction was higher than control and **not** higher than the familiar-activities group.
- **Harasymchuk et al. (2021)**: approach relationship goals predicted planning more exciting dates, which predicted self-expansion and closeness a week later. Self-rated excitement drove the effects more than coder-rated excitement. Correlational.
- **Harasymchuk et al. (2022)**: 122 couples, 21-day diary and 3-month follow-up. Relational boredom **obstructed** the occurrence and quality of exciting shared activities, and fewer such activities accounted for declines in passion. Lower-quality activities reduced intentions to repeat them. The authors cite Girme et al. (2014): people who saw their partner as less dedicated to a date felt less close and satisfied afterward.
- No meta-analysis of shared novel activities and relationship quality was found in this review.

### Strength

**Moderate** that novel or exciting shared activities are associated with, and can briefly boost, relationship quality and desire (consistent across lab, diary, longitudinal and one RCT). **Weak or mixed** that exciting activities beat pleasant or familiar ones on satisfaction, and for durable long-term effects.

### Design implication

A novelty nudge is reasonable, but the claim should be modest, and three details matter. First, "new" should be defined by the couple (self-rated excitement mattered more than outside ratings), and "new to us" can be inferred from the app's own history. Second, novelty must never override mutual acceptability: a reluctant partner lowers the quality of the activity, which can make the couple less likely to try again. Third, the couples who most need novelty are the least likely to act on it, so the nudge has to be low effort (ready-made ideas already on the list), not a challenge.

### Recommended default

Automatically tag ideas never done together as "new to us". When at least one such idea is mutually acceptable, include at most **one** of them among the 3 options, labeled lightly ("something new"). Offer an optional, dismissible "try something new?" toggle in Surprise me. No recurring novelty pushes. Copy: "Trying new things together is linked with feeling closer," with no promises.

---

## 4. Why both partners defer, and how to help them state preferences

### Evidence

- **Pluralistic ignorance.** People misjudge others' private attitudes from public behavior (Prentice and Miller 1993). In relationships specifically, people attribute their own inaction to fear of rejection but a potential partner's identical inaction to lack of interest (Vorauer and Ratner 1996, six studies, N = 544). The couples' "I don't know, what do you want?" loop fits this pattern: each reads the other's deference as a real lack of preference.
- **Abilene paradox.** Harvey (1974) is an essay and parable about groups agreeing to what no one wants; it is a useful name for the pattern but not empirical evidence.
- **Partners do not know each other's preferences as well as they think.** People overestimate how readable their internal states are (illusion of transparency; Gilovich, Savitsky and Medvec 1998), and this egocentric overestimate is larger with friends and spouses than with strangers (closeness-communication bias; Savitsky et al. 2011, title-level verification). In a study of 58 younger and 20 older couples, prediction of a partner's preferences was better than chance, but longer relationships went with **lower** accuracy and **greater** overconfidence (Scheibehenne, Mata and Todd 2011).
- **Communal motivation.** A meta-analysis of 100 studies (N = 26,645) found general and partner-specific communal motivation positively related to relationship well-being for both partners and to personal well-being, but unmitigated communion (care for others devoid of self-concern) was not related to personal well-being (Le et al. 2018). Two very accommodating partners may be in either camp.
- **Sacrifice.** Approach motives for sacrifice are associated with better well-being and relationship quality, avoidance motives with worse, especially over time (Impett, Gable and Peplau 2005). A meta-analysis (82 data sets, N = 32,053) found willingness to sacrifice and satisfaction with sacrifice positively associated with well-being, but behavioral sacrifice slightly negatively associated with one's own personal well-being (r = -.07) and perceived costs of sacrifice negatively associated with own and partner outcomes (r = -.10 to -.26) (Righetti et al. 2020).
- **Suppression during sacrifice.** Suppressing emotions while sacrificing was associated with lower emotional well-being and relationship quality for both partners in a 14-day diary, and with lower satisfaction and more thoughts of breaking up 3 months later, mediated by lower felt authenticity (Impett et al. 2012). One important moderator: for people high in interdependent self-construal, suppressing negative emotions during sacrifice felt authentic and was beneficial (Le and Impett 2013), so the "always say it" rule is culturally variable.
- **Saying no.** Across multiple studies, people who decline invitations overestimate how much the decline will anger or hurt the inviter, partly because they overestimate how much the inviter focuses on the decline itself (Givi and Kirk 2024).
- **Interventions that help preferences surface.** Independent judgments lose diversity and information once people see each other's answers (Lorenz et al. 2011). In a meta-analysis of 65 hidden-profile studies, groups discussed shared information far more than unique information and were eight times less likely to find the best answer when information was distributed; pooling unique information improved decisions (Lu, Yuan and McLeod 2012). Recommender users shift their ratings toward whatever prediction is displayed, accurate or not (Cosley et al. 2003). Offering explicit delegation keeps people from abandoning difficult choices (Steffel and Williams 2018). Politeness norms are a plausible extra driver, but no politeness-specific source was verified for this review.

### Strength

**Moderate.** Pluralistic ignorance, poor partner prediction, the sacrifice and suppression findings and the social-influence findings each rest on several studies or meta-analyses, but none tests couples choosing dinner.

### Design implication

For this user group the core problem is **disclosure, not choice**. Each partner needs a cheap, private, face-saving way to state a preference before seeing the other's. The app should never use "guess what your partner wants" as an input, since those guesses are confidently wrong in long relationships. Honesty should be framed as a gift to the partner, which the decline research supports.

### Recommended default

- Ratings are entered **blind**: neither partner sees the other's rating of an idea until both have rated it, and the decision screen shows joint results, not individual scores, by default.
- A one-tap "not for me" that needs no reason and is never shown as "Sam vetoed this"; the idea simply does not appear in joint suggestions.
- Copy at rating time: "Rate it for you, not for your partner. Honest answers make better picks for both of you."
- An explicit "You choose tonight" hand-off is always available (see section 5 for how it is balanced).

---

## 5. Joint decisions in couples, turn-taking and scorekeeping

### Evidence

- **Corfman and Lehmann (1987)**: in couples' experimental sequences of product decisions, the strongest predictors of relative influence were relative preference intensity and the outcomes of preceding joint decisions. Couples already balance influence over time and defer to whoever cares more.
- **Su, Fern and Ye (2003)**: a dynamic model of spousal purchase decisions. Per a secondary summary (full text not reviewed), spouses did not return coercion with coercion within a decision but tended to alternate their use of strong influence across decisions, and post-decision evaluations of influence and satisfaction shaped later decisions.
- **Communal vs exchange norms.** In communal relationships benefits are given in response to needs; in exchange relationships, to create or repay obligation (Clark and Mills 1979). In three studies, people expecting or in exchange relationships kept track of individual inputs into a joint task (for example 88.2% chose a different-colored pen from their partner in Study 1), while people in communal conditions did not (12.5%), and existing friends never exceeded chance (Clark 1984). Clark's (1985) review classes keeping track of individual inputs as a behavior that supports compatibility only in exchange relationships, but explicitly notes that **turn-taking is compatible with communal norms** when needs are equal or unclear (her example: spouses taking turns at the dishes). It also reports that people expecting a communal relationship rated consensus as more appropriate than majority rule.
- **Clark et al. (2010)**: newlyweds saw a need-based communal norm as ideal and mostly followed it; greater use of an exchange norm was associated with lower satisfaction two years into marriage. Insecure attachment predicted exchange-norm use. Older work similarly linked high exchange orientation in both spouses with worse marital adjustment (Murstein, MacDonald and Cerreto 1977) and found inequity less distressing for people low in exchange orientation (Buunk and VanYperen 1991) (both via secondary citations).
- **Fairness still matters.** In 1,500 couples, women's sense of being under-benefited predicted later divorce (DeMaris 2007).
- **Felt power beats balance.** In 181 couples, personal sense of power and satisfaction with power predicted both partners' relationship quality; positional power and the balance of power did not (Korner and Schutz 2021).
- **Turn-taking in group recommenders.** The "Fairness" strategy, which lets members choose in turn, performed well for groups with uniform or coalitional preferences in preregistered studies (Barile et al. 2023), and Masthoff (2004) found people valued giving each member their best-rated item at some point in a sequence.

### Strength

**Moderate** that explicit scorekeeping is an exchange behavior and that exchange-norm use goes with lower marital satisfaction (lab experiments plus longitudinal data, though correlational). **Weak to moderate** for couples' natural alternation (consumer studies from 1987 and 2003). No study tested a visible turn tracker in an app.

### Design implication

Alternation is natural, fair and compatible with communal norms; what harms communal relationships is **visible accounting** (tallies, win counts, "you owe me"). Felt agency matters more than strict balance, and couples legitimately defer to whoever cares more on a given night. So "Whose pick" should make the **next turn** obvious, to end the "you pick / no, you pick" loop, while keeping the ledger out of sight and allowing communal flexibility.

### Recommended default ("Whose pick" presentation)

- Show a single pointer: "Next pick: Sam". No counts, no percentages, no "Alex has picked 7 of the last 10", no leaderboard or streaks.
- "Pass it to Alex" (gift the turn) and "Let's decide together" are always one tap away. Gifting does not create a debt or a visible record.
- The app keeps the turn log internally and quietly self-corrects: if one partner has had many more picks over the last several decisions, the pointer moves to the other. Nobody sees the arithmetic.
- Allow "I'd really like to choose tonight" as a request the partner can accept, which respects preference intensity (Corfman and Lehmann) and the communal needs norm.
- History records what you did and how it was, not who won.

---

## 6. Aggregating two people's preferences

### Evidence

**Group recommender studies.**

- **Masthoff (2004)**: when people chose TV sequences for a hypothetical group from members' ratings, they used the Average, Average Without Misery and Least Misery strategies and "care about fairness and avoiding individual misery". When judging how satisfied members would be, people normalized ratings, deducted for misery and treated ratings non-linearly (extremes count more). They also put more weight than expected on giving each person their best-rated item.
- **Barile et al. (2023)**, two preregistered studies (N = 399 and N = 288): Most Pleasure (pick the item someone rated highest) was judged least fair, least consensual and least satisfying. Majority and Approval Voting were judged less fair than Least Misery. The best strategy depended on how divergent the group was: Additive (average) did best for divergent groups, and the turn-based Fairness strategy did well for uniform and coalitional groups. Explanations of the strategy added nothing. An earlier within-subject study with the same scenario (Tran et al. 2019) ranked Majority and Additive above Least Misery, so the Least Misery advantage is **contested**. All of these used hypothetical groups, not couples.
- **Communal norms favor consensus rules** over majority rule (Clark 1985), which for two people means rules that respect both, not a rule that lets one enthusiasm swamp the other's dislike.

**Formal properties for two people.**

| Rule | Two-person form | Strengths | Weaknesses |
|---|---|---|---|
| Average (additive utilitarian) | (a + b) / 2 | Uses intensity; did best for divergent groups (Barile) | Allows misery: (10, 3) beats (6, 6); rewards exaggeration |
| Minimum (least misery, Rawlsian) | min(a, b) | Never picks something one person dislikes; perceived fair (Barile, contested) | Ignores enthusiasm; many ties; the harsher or more honest rater dictates; a low rating is a cheap veto |
| Leximin | min, ties broken by sum | Keeps "no misery" and uses enthusiasm to break ties | Still sensitive to rating style |
| Product (Nash bargaining) | (a - d_a)(b - d_b), d = each person's "would rather stay home" point | Axiomatically efficient and fair (Nash 1950); invariant to each person's rescaling of their own scale, so a generous rater does not dominate | Needs a sensible disagreement point; harder to explain |
| Threshold then average ("average without misery") | Drop items where either is below t; average the rest | What people spontaneously do (Masthoff); simple to explain | Threshold is arbitrary; raw thresholds interact with rating style |
| Most pleasure | max(a, b) | None for couples | Worst perceived fairness (Barile) |

**Rank merging.** For two people, Borda count is the sum of rank positions (equivalent to averaging ranks). Kemeny aggregation is degenerate with two voters (any ranking "between" the two is optimal), so it adds nothing. **Fallback bargaining** (Brams and Kilgour 2001) has both parties descend their rankings together until an item appears on both: it picks the item whose worse rank is best, is always Pareto-optimal and lands at least "middling" for everyone. It is the rank analogue of least misery.

**Fair-division and selection protocols.** Cut-and-choose is the classic two-person envy-free procedure for divisible goods (Brams and Taylor 1996); choosing one shared activity is not a divisible-goods problem, so the closer models are arbitrator-selection procedures. De Clippel, Eliaz and Knight (2014) show that simultaneous veto-and-rank procedures are manipulable. In their lab, only 26% to 50% of subjects reported truthfully, and many outcomes were inefficient or failed a "minimal satisfaction" test (each party should get at least their median option). By contrast, sequential **shortlisting** (one party shortlists (n+1)/2 of n options; the other picks) and alternating offers and vetoes both produced better outcomes. The lab also showed social preferences at work: 42% of first movers included a compromise option in their shortlist, apparently to look fair, and 19% of second movers sacrificed their own payoff to punish a shortlist that looked greedy. Making proposals that can be rejected, instead of directly deleting options, made these social preferences (including retaliation) significantly less salient. The "rule of k names" (one side proposes k, the other picks) is a widely used real-world version (Barbera and Coelho 2010).

**Properties of "Three and cut"** (a proposer P presents 3 options, the cutter C removes 1, P picks from the remaining 2), assuming sincere play:

- The outcome is never C's least-favorite of the three, and it is P's first or second choice. Both partners therefore get at least their median of the three, and the outcome is Pareto-efficient within the set (no remaining option is better for both).
- P has a strong advantage: P gets their favorite of the three unless C prefers one of P's other two to it. If P also chooses which three to show, P can stack the set with their own favorites, and C's single cut protects C only weakly.
- It is sequential and simple, so it resists the manipulation seen in simultaneous veto-rank procedures.
- Choosing and rejecting weigh different features: options with both strong pros and strong cons are both chosen and rejected more often (Shafir 1993). A "cut" step will tend to remove polarizing ideas, which protects against misery but also against novelty.
- A balanced variant is "offer 3, partner picks" (shortlisting with n = 5, shortlist of 3), which de Clippel and colleagues found Pareto-efficient and median-guaranteeing.

**Strategic misreporting between partners.** Under the minimum rule, rating the partner's favorites low is a cheap veto; under the average, exaggerating extremes increases influence. In practice, for this user group the more likely distortion is the reverse: **compression upward** (rating everything 7 or 8 to be agreeable) or rating what the partner is believed to want. Countermeasures: blind entry (section 4); rating when an idea is added rather than at decision time, so ratings are not made strategically against a specific rival; per-person rank normalization, which makes exaggeration useless because only order counts; a raw threshold kept for "would I be unhappy doing this" (an honest veto is a feature, not a bug); and sequential protocols with alternating roles. Couples also play a repeated game with reputational stakes, which favors honesty.

### Strength

**Moderate** that people dislike outcomes that make one member miserable and judge "most pleasure" unfair; **contested** whether least misery beats averaging; **weak** for which formula couples prefer (no couple-specific studies). **Strong (mathematical)** for the formal properties of the protocols and rules.

### Design implication

Keep the brief's instinct (protect against misery) but avoid pure minimum on raw scores: it lets the harsher or more honest rater dictate, ignores enthusiasm, ties constantly, and turns low ratings into vetoes. Combine an absolute "no misery" filter on raw ratings with a relative, rating-style-proof ranking.

### Recommended default

**Rate mode:**

1. **Eligibility (no misery):** an idea is eligible only if both raw ratings are at least 6 (the "happy to do it" band). If fewer than 3 ideas qualify, relax to 5 and say so.
2. **Ranking:** convert each person's ratings to within-person percentiles (rank among all their ratings, scaled to 0 to 1, with a small offset so nothing is 0), then rank eligible ideas by the **geometric mean** of the two percentiles. This is a Nash-product rule: it rewards ideas both are relatively keen on, penalizes lopsided ones, and is immune to one partner rating generously.
3. **Display:** top 3, kept distinct, labeled "you both like these". Offer "play it safe" (leximin: highest lower score) as an alternative mode, not the default.

**Rank mode:** have each partner rank only a short candidate set (5 to 8 eligible ideas), not the whole list. Pick by **fallback bargaining** (best worse-rank), with ties broken by Borda sum.

**Three and cut:** draw the three from the **eligible pool** (both at least 6), or let the proposer choose three only from that pool. Alternate the proposer role each time. Frame the middle step as "pass on one" rather than "cut", given the lab evidence that propose-and-reject procedures made retaliation-style social preferences less salient than direct deletion. Offer "offer 3, you pick" as a variant for nights when the proposer wants to hand over more control.

---

## 7. Rating vs ranking vs pairwise vs thumbs

### Evidence

- **Ratings invite nondifferentiation.** Some survey respondents avoid hard trade-offs by rating everything high and equal; once these nondifferentiators are removed, rating results resemble ranking results, leading the authors to suggest ranking "may be the superior method" for values (Krosnick and Alwin 1988; see also Alwin and Krosnick 1985). For accommodating partners this is the central risk.
- **Response styles.** People differ systematically in how they use scales (acquiescence, extreme responding, midpoint responding) independent of content (Baumgartner and Steenkamp 2001, via secondary sources). Masthoff (2004) found people normalize ratings when judging others' satisfaction. Collaborative filtering has long mean-centered each user's ratings for the same reason (Resnick et al. 1994; Herlocker et al. 1999).
- **Ratings are noisy and suggestible.** Users re-rating the same movies were inconsistent enough to measurably affect recommendation accuracy (Amatriain, Pujol and Oliver 2009). Users rated consistently across scale formats but shifted toward whatever prediction was displayed (Cosley et al. 2003).
- **Scale length.** Reliability, validity and discriminating power improved with more response categories up to roughly 7 to 10, and respondents preferred the 10-point scale, with 7 and 9 close behind (Preston and Colman 2000). A 1 to 10 scale is reasonable.
- **Thumbs.** Netflix reported a 200% increase in rating activity when it tested thumbs instead of stars (Netflix 2017; industry report, not peer reviewed). Binary input is cheap but loses intensity, which the Nash-style ranking needs.
- **Pairwise choice** is cognitively simple per judgment and forces differentiation, but needs more judgments; no couple-specific evidence was verified.

### Strength

**Moderate.**

### Design implication

Use ratings for absolute acceptability (is this a "no"?) and relative transforms for ranking. Watch for compressed raters and give them an easy forced-choice way to differentiate instead of asking them to rate more carefully.

### Recommended default

- Rate once, when an idea is added or first seen, on **1 to 10 with labeled bands**: 1 to 3 "rather not", 4 to 5 "meh", 6 to 7 "happy to", 8 to 10 "excited". A fast path of four buttons mapping to 2, 5, 7 and 9 keeps effort near thumbs level.
- Normalize per person (within-person percentiles) for ranking; keep raw scores for the eligibility threshold.
- If a partner's ratings are compressed (for example, a standard deviation under 1 across 10 or more ideas), occasionally offer quick "this or that?" pairs among their top-rated ideas to break ties. Never label it as a problem.
- Never show a predicted or partner rating while someone is rating.

---

## 8. Randomization and "Surprise me"

### Evidence

- **Levitt (2021)**, a large randomized field experiment: people stuck on a decision flipped a (virtual) coin. For important decisions such as quitting a job or ending a relationship, those told by the coin to make a change were more likely to change, more satisfied with their decision and happier six months later. Caveats: self-selected participants, self-reported outcomes, and stakes very different from dinner.
- **Jaffe, Reutner and Greifeneder (2019)**: two online studies with menu choices. A coin or die suggestion strengthened people's immediate feelings about which option they preferred (for example r = 0.42 for preference feeling in Study 1), yet choices were not significantly tied to the suggestion. People used the randomizer as a catalyst, not a decider.
- **Jaffe and Greifeneder (2021)**, three studies: affective reactions to a coin's outcome validly reflected previously stated preferences, but flipping did not make decisions more aligned with prior preferences than a control.
- **Keren and Teigen (2010)**: people judge a coin toss fair yet resist using one, even when no argument favors either option. Concrete randomizers seem more repugnant than the abstract principle of a random device, but randomizers become acceptable to counter potential partiality.
- Delegating a choice is driven by avoiding responsibility for a wrong choice (Steffel and Williams 2018); a neutral randomizer offers the same relief without putting the burden on the partner.

### Strength

**Moderate** for the catalyst effect (small studies with consistent results) and fairness perceptions; **weak** for transfer of Levitt's life-decision findings to everyday choices.

### Design implication

"Surprise me" is best framed as a suggestion to react to, not a verdict. People's gut reactions to a random suggestion carry real preference information worth capturing. Restricting the draw to mutually liked ideas makes the randomizer both fair and safe, and its neutrality removes blame from either partner.

### Recommended default

- Draw one idea at a time from the **eligible pool** (both at least 6), weighted by joint score and excluding things done recently. Say plainly that it is random.
- Show "Let's do it" and "Not this one". After two passes, switch to the 3-option view instead of rerolling forever.
- Record passes privately as weak preference signals (lower that idea's weight for a while). Never show "you rejected 5 suggestions".

---

## 9. Maximizers, satisficers, regret and joint choices

### Evidence

- **Schwartz et al. (2002)**: across seven samples, maximization correlated negatively with happiness, optimism, self-esteem and life satisfaction and positively with depression, perfectionism and regret; maximizers were less satisfied with consumer decisions, more sensitive to social comparison and regret.
- **Measurement critiques.** The original scale is multidimensional; alternative search and decision difficulty drive the negative correlations, while high standards can be neutral or positive (Diab et al. 2008 and later work, via secondary sources; Cheek and Schwartz 2016). A 2020 study found maximizing as a strategy (searching alternatives) related to lower well-being but maximizing as a goal (high standards) unrelated (Vargova, Zibrinova and Banik 2020).
- **Belli et al. (2022)**, meta-analysis of 683 effect sizes from 108 papers (47,245 respondents): maximizing is associated with lower well-being, and the deficit is smaller when choices are less complex and when the decision-maker focuses on the process rather than the outcome.
- Choosing for others reverses choice overload (Polman 2012), and delegating hard choices relieves responsibility for regret (Steffel and Williams 2018).

### Strength

**Moderate**, but correlational, and the construct's measurement is contested.

### Design implication

Small sets, low complexity and a focus on the experience rather than "the best option" are exactly the conditions that buffer maximizers. Showing counterfactuals after a decision ("you could also have done...") feeds the comparison and regret that hurt maximizers.

### Recommended default

Keep 3 options with "deal 3 more" (never "show all" at the decision moment). Avoid "best", "top-rated" and "optimal" language; use "good picks for you both". After a decision, show only the choice and a quick "have fun", with no alternatives. Let a maximizing partner browse freely before a decision, where browsing is less prone to overload.

---

## 10. Ethics of nudges in a relationship app

### Evidence

- **Self-determination theory.** Well-being depends on autonomy, competence and relatedness (Ryan and Deci 2000). In relationships, need fulfillment predicted individual and relationship well-being, both partners' fulfillment mattered, and better post-disagreement relationship quality ran through more autonomous reasons for being in the relationship (Patrick et al. 2007). The METUX framework applies SDT to technology design (Peters, Calvo and Ryan 2018).
- **Rewards.** Engagement-, completion- and performance-contingent rewards undermined free-choice intrinsic motivation (d = -0.40, -0.36 and -0.28) in a meta-analysis of 128 experiments (Deci, Koestner and Ryan 1999). Points or badges for going on dates risk turning time together into a task.
- **Streaks.** Highlighting an intact streak increased later engagement relative to a highlighted broken streak, independent of actual past behavior, because people treat keeping a logged streak as a goal in itself; the effect was stronger when people blamed themselves for the break (Silverman and Barasch 2023). In a couple app a broken streak can read as relationship failure.
- **Notifications.** In a within-person experiment (N = 221), a week with alerts on produced more inattention and hyperactivity symptoms than a week with alerts off (Kushlev, Proulx and Dunn 2016). In a randomized field experiment (n = 237), batching notifications three times a day improved well-being via better attention, while hourly batching had few benefits (Fitz et al. 2019).
- **Dark patterns.** Taxonomies of manipulative design include nagging and confirmshaming-style tactics (Gray et al. 2018); a crawl of about 11,000 shopping sites found deceptive patterns at scale (Mathur et al. 2019).
- **Saying no** is less costly than people fear (Givi and Kirk 2024), so the app can reduce, not exploit, the fear of declining.

### Strength

**Moderate** for the general findings (meta-analysis, RCTs). **Weak and inferential** for how they apply to a couple app.

### Design implication

The app should feel like a shared tool both people choose to use, never a scoreboard, a chore list or a monitor of the partner. Anything that counts, ranks, nags, guilts or compares partners works against the communal norms the app wants to support.

### Recommended default

- No streaks, points, badges or leaderboards; no "you haven't planned a date in 2 weeks".
- Notifications only for things that need the other partner (for example "Sam dealt 3 options"), batched, with an opt-in weekly "plan something?" reminder at most.
- "Not tonight", "skip" and "pass" are always neutral and never cost anything.
- No confirmshaming copy ("Are you sure you don't want to make Sam happy?").
- Individual ratings private by default; no activity tracking of the partner (who opened what, when).
- Easy pause, export and delete, including for one partner leaving.

---

## 11. Shared memories: savoring, reminiscing and capitalization

### Evidence

- **Capitalization.** Sharing positive events with others was associated with more daily positive affect and well-being beyond the event itself, especially when the listener responded actively and constructively; enthusiastic partner responses were associated with intimacy and daily marital satisfaction (Gable et al. 2004, four studies). In 79 dating couples, responses to positive-event disclosures predicted relationship well-being and break-up two months later more strongly than responses to negative events (Gable, Gonzaga and Strachman 2006). A later review emphasizes benefits for the responder as well (Peters, Reis and Gable 2018).
- **Reminiscing.** Bryant, Smart and King (2005) report boosting happiness through structured positive reminiscence (title and metadata verified; details of the effect not re-checked in this review).
- **Anticipation.** People derive more happiness from anticipating experiential purchases than material ones, and waiting for experiences is more pleasurable and exciting (Kumar, Killingsworth and Gilovich 2014, four studies).
- **Shared experience.** Two small lab studies found experiences more intense when shared simultaneously with another person, for good and bad (Boothby, Clark and Bargh 2014). Treat as tentative.

### Strength

**Moderate** for capitalization; **moderate** for anticipation; **weak to moderate** for reminiscence interventions and for amplification.

### Design implication

History is well justified as a memory and capitalization feature, and a "planned" state supports anticipation. It should not become a ledger (who picked, how often, ratios).

### Recommended default

- After an activity, one gentle, dismissible prompt to both partners: a quick reaction (updates the idea's rating), an optional photo and an optional one-line note.
- A "coming up" view for planned activities to support anticipation.
- Opt-in "remember when" resurfacing about once a month, with a way for each partner to react to the other's note (an active-constructive moment).
- History shows memories and favorites ("places you both loved"), not counts of whose pick it was.

---

## 12. Other findings that should change the design

1. **Partners are confidently wrong about each other's preferences** (Scheibehenne, Mata and Todd 2011; Savitsky et al. 2011; Gilovich et al. 1998). Build everything around asking, not guessing. Never let a partner rate "for" the other. The app's core value proposition is eliciting real preferences, not optimizing over known ones.
2. **Declines cost less than people fear** (Givi and Kirk 2024). Put this finding in onboarding microcopy: "Saying 'not that one' helps your partner more than you think."
3. **Seeing others' answers first erases information** (Lorenz et al. 2011; Lu, Yuan and McLeod 2012; Cosley et al. 2003). Blind, simultaneous rating is the single most important protection for two accommodating people.
4. **Delegation is a legitimate coping strategy** (Steffel and Williams 2018), and choosing for others reverses overload (Polman 2012). "You choose for us tonight" is a good feature, as long as it feeds the quiet turn balancing in section 5.
5. **Relational boredom blocks the cure** (Harasymchuk et al. 2022). Novelty must be low effort and pre-curated, because bored couples are least likely to seek it out.
6. **Felt power beats balance** (Korner and Schutz 2021). Measure success in evaluation by whether each partner feels their preferences count, not by perfect pick parity.
7. **Choosing and rejecting weigh different features** (Shafir 1993). The frame of a step ("keep two" vs "cut one") changes which options survive; test both and expect cut-framing to remove polarizing, novel ideas.
8. **Simultaneous veto procedures invite strategic play; sequential ones resist it** (de Clippel, Eliaz and Knight 2014). Prefer sequential protocols (Three and cut, Whose pick) when stakes feel high to the couple.

---

## 13. Recommended defaults at a glance

- Decision moment: 3 distinct options, "deal 3 more", unlimited browsing elsewhere.
- Ratings: 1 to 10 with labeled bands and a 4-button fast path; blind until both rate; rate for yourself; no predicted ratings shown.
- Scoring: eligible if both raw at least 6; rank by geometric mean of within-person percentiles; "play it safe" (leximin) as an option.
- Rank mode: rank 5 to 8 eligible ideas; fallback bargaining with Borda tie-break.
- Three and cut: three from the eligible pool; alternate proposer; "pass on one" framing; "offer 3, you pick" variant.
- Whose pick: "Next pick: Sam", gift and decide-together buttons, hidden self-correcting balance, no counts.
- Surprise me: eligible pool, weighted, explicit randomness, two passes then 3 options, passes logged privately.
- Novelty: auto "new to us" tag, at most one new idea among the 3, optional toggle, modest copy.
- Nudges: no streaks, points or guilt; batched notifications; opt-in weekly reminder at most; private individual ratings.
- History: memories, notes, photos, "remember when", "coming up"; no tallies.

---

## 14. The brief's claims, assessed

| Brief claim | Verdict | Reason and reframing |
|---|---|---|
| Show 3 options because of choice overload | Partly supported | Overload is conditional (meta-analytic mean near zero), but the app's decision moment matches the moderators that produce it. Keep 3 as a default for the decision moment, not as a law; browsing stays unlimited. |
| "Decision fatigue" as a rationale | Not supported | Ego depletion failed large preregistered replications (d = 0.04 and d = 0.06) and field evidence is mixed. Reframe as reducing effort and the social risk of stating preferences. |
| Combined scoring avoids ideas one person dislikes | Supported, with modification | People spontaneously avoid misery and judge "most pleasure" unfair; communal norms favor consensus rules. Use a raw no-misery threshold plus per-person-normalized ranking, not raw minimum. |
| Rank by the lower of the two scores rather than the average | Partly supported | Least misery was perceived as fairer than majority rules in one preregistered study but not another; raw minimum ignores enthusiasm and lets the harsher rater dictate. Offer as a "play it safe" mode. |
| Both rated 6+ threshold | Supported | Matches "average without misery", which people use spontaneously. Pair with normalization for ranking. |
| Honest list rule (only add or rate ideas you'd be happy doing) | Partly supported | Avoidance-motivated sacrifice, suppression and reluctant participation are costly. But "only add" can block trying a partner's interests. Reframe as honest rating: add freely, rate for yourself. |
| Novelty nudge citing self-expansion | Partly supported | Consistent short-term evidence, one RCT, no meta-analysis; exciting beat familiar on desire but not clearly on satisfaction. Nudge occasionally, keep it mutually acceptable, claim modestly. |
| Visible, fair turn-taking | Partly supported | Alternation is natural and communal-compatible; visible tallies are an exchange behavior linked with lower satisfaction. Show whose turn, hide the ledger. |
| Saying no should feel easy | Supported | Decliners overestimate the cost of declining; suppression during sacrifice is costly. Neutral, reason-free "not for me". |
| Surprise me among mutually well-rated ideas | Supported | Randomizers act as catalysts that clarify preferences and are judged fair; restricting to mutually liked ideas prevents misery. Frame as a suggestion to react to. |
| Three and cut is a fair protocol | Partly supported | Guarantees each partner at least their median of the three and is manipulation-resistant, but strongly favors the proposer, especially if the proposer chooses the three. Draw from the eligible pool and alternate roles. |
| Rank mode merges orders | Supported, with specification | Use fallback bargaining (best worse-rank) with Borda tie-break, over a short candidate set. Kemeny adds nothing for two people. |
| History of what was done | Supported | Capitalization, reminiscence and anticipation research support it, as a memory feature rather than a scoreboard. |

---

## References

1. Alwin, D. F., and Krosnick, J. A. (1985). The measurement of values in surveys: A comparison of ratings and rankings. *Public Opinion Quarterly, 49*(4), 535-552. https://doi.org/10.1086/268949
2. Amatriain, X., Pujol, J. M., and Oliver, N. (2009). I like it... I like it not: Evaluating user ratings noise in recommender systems. *UMAP 2009, LNCS 5535*, 247-258. https://doi.org/10.1007/978-3-642-02247-0_24
3. Anderson, C. J. (2003). The psychology of doing nothing: Forms of decision avoidance result from reason and emotion. *Psychological Bulletin, 129*(1), 139-167. https://doi.org/10.1037/0033-2909.129.1.139
4. Aron, A., Norman, C. C., Aron, E. N., McKenna, C., and Heyman, R. E. (2000). Couples' shared participation in novel and arousing activities and experienced relationship quality. *Journal of Personality and Social Psychology, 78*(2), 273-284. https://doi.org/10.1037/0022-3514.78.2.273
5. Barbera, S., and Coelho, D. (2010). On the rule of k names. *Games and Economic Behavior, 70*(1), 44-61. https://ideas.repec.org/p/aub/autbar/636.04.html (working paper record)
6. Barile, F., Draws, T., Inel, O., Rieger, A., Najafian, S., Ebrahimi Fard, A., Hada, R., and Tintarev, N. (2023). Evaluating explainable social choice-based aggregation strategies for group recommendation. *User Modeling and User-Adapted Interaction, 34*(1), 1-58. https://doi.org/10.1007/s11257-023-09363-0
7. Baumgartner, H., and Steenkamp, J.-B. E. M. (2001). Response styles in marketing research: A cross-national investigation. *Journal of Marketing Research.* https://pure.psu.edu/en/publications/response-styles-in-marketing-research-a-cross-national-investigat/ (verified via secondary sources only)
8. Belli, A., Carrillat, F. A., Zlatevska, N., and Cowley, E. (2022). The wellbeing implications of maximizing: A conceptual framework and meta-analysis. *Journal of Consumer Psychology.* https://doi.org/10.1002/jcpy.1283
9. Boothby, E. J., Clark, M. S., and Bargh, J. A. (2014). Shared experiences are amplified. *Psychological Science, 25*(12), 2209-2216. https://doi.org/10.1177/0956797614551162
10. Brams, S. J., and Kilgour, D. M. (2001). Fallback bargaining. *Group Decision and Negotiation, 10*(4), 287-316. https://doi.org/10.1023/A:1011252808608
11. Brams, S. J., and Taylor, A. D. (1996). *Fair Division: From Cake-Cutting to Dispute Resolution.* Cambridge University Press. https://doi.org/10.1017/CBO9780511598975
12. Bryant, F. B., Smart, C. M., and King, S. P. (2005). Using the past to enhance the present: Boosting happiness through positive reminiscence. *Journal of Happiness Studies, 6*(3), 227-260. https://doi.org/10.1007/s10902-005-3889-4 (metadata verified; findings not re-checked)
13. Buunk, B. P., and VanYperen, N. W. (1991). Referential comparisons, relational comparisons, and exchange orientation: Their relation to marital satisfaction. *Personality and Social Psychology Bulletin, 17*, 709-717. (cited via secondary sources) https://instruct.uwo.ca/psychology/153-kings/overheads2/2-7.htm
14. Carter, E. C., Kofler, L., Forster, D. E., and McCullough, M. E. (2015). A series of meta-analytic tests of the depletion effect. *Journal of Experimental Psychology: General, 144*(4), 796-815. https://doi.org/10.1037/xge0000083
15. Cheek, N. N., and Schwartz, B. (2016). On the meaning and measurement of maximization. *Judgment and Decision Making.* https://cambridge.org/core/services/aop-cambridge-core/content/view/F4790B9B64558405453CA105B0C4EDA1/S1930297500007257a.pdf/on-the-meaning-and-measurement-of-maximization.pdf
16. Chernev, A., Bockenholt, U., and Goodman, J. (2015). Choice overload: A conceptual review and meta-analysis. *Journal of Consumer Psychology, 25*(2), 333-358. https://doi.org/10.1016/j.jcps.2014.08.002
17. Clark, M. S. (1984). Record keeping in two types of relationships. *Journal of Personality and Social Psychology, 47*(3), 549-557. https://doi.org/10.1037/0022-3514.47.3.549
18. Clark, M. S. (1985). Implications of relationship type for understanding compatibility. In W. Ickes (Ed.), *Compatible and Incompatible Relationships* (chapter 5). Springer-Verlag. https://clarkrelationshiplab.yale.edu/sites/default/files/files/Implications%20of%20relationship%20type%20for%20understanding%20compatibility.pdf
19. Clark, M. S., and Mills, J. (1979). Interpersonal attraction in exchange and communal relationships. *Journal of Personality and Social Psychology, 37*(1), 12-24. https://doi.org/10.1037/0022-3514.37.1.12
20. Clark, M. S., Lemay, E. P., Graham, S. M., Pataki, S. P., and Finkel, E. J. (2010). Ways of giving benefits in marriage: Norm use, relationship satisfaction, and attachment-related variability. *Psychological Science, 21*(7), 944-951. https://doi.org/10.1177/0956797610373882
21. Corfman, K. P., and Lehmann, D. R. (1987). Models of cooperative group decision-making and relative influence: An experimental investigation of family purchase decisions. *Journal of Consumer Research, 14*(1), 1-13. https://ideas.repec.org/r/oup/jconrs/v14y1987i1p1-13.html
22. Cosley, D., Lam, S. K., Albert, I., Konstan, J. A., and Riedl, J. (2003). Is seeing believing? How recommender system interfaces affect users' opinions. *CHI 2003*, 585-592. https://doi.org/10.1145/642611.642713
23. Coulter, K., and Malouff, J. M. (2013). Effects of an intervention designed to enhance romantic relationship excitement: A randomized-control trial. *Couple and Family Psychology: Research and Practice, 2*(1), 34-44. https://rune.une.edu.au/web/handle/1959.11/14155
24. Dang, J., Barker, P., Baumert, A., et al. (2021). A multilab replication of the ego depletion effect. *Social Psychological and Personality Science, 12*(1), 14-24. https://doi.org/10.1177/1948550619887702
25. Danziger, S., Levav, J., and Avnaim-Pesso, L. (2011). Extraneous factors in judicial decisions. *PNAS, 108*(17), 6889-6892. https://doi.org/10.1073/pnas.1018033108
26. de Clippel, G., Eliaz, K., and Knight, B. (2014). On the selection of arbitrators. *American Economic Review, 104*(11), 3434-3458. https://doi.org/10.1257/aer.104.11.3434 (working paper: https://www.tau.ac.il/~kfire/arbitrators%20july%202012.pdf)
27. Deci, E. L., Koestner, R., and Ryan, R. M. (1999). A meta-analytic review of experiments examining the effects of extrinsic rewards on intrinsic motivation. *Psychological Bulletin, 125*(6), 627-668. https://doi.org/10.1037/0033-2909.125.6.627
28. DeMaris, A. (2007). The role of relationship inequity in marital disruption. *Journal of Social and Personal Relationships, 24*(2), 177-195. https://doi.org/10.1177/0265407507075409
29. Dhar, R. (1997). Consumer preference for a no-choice option. *Journal of Consumer Research, 24*(2), 215-231. https://doi.org/10.1086/209506
30. Diab, D. L., Gillespie, M. A., and Highhouse, S. (2008). Are maximizers really unhappy? The measurement of maximizing tendency. *Judgment and Decision Making.* https://cambridge.org/core/services/aop-cambridge-core/content/view/73A1FB6A9BCBC4D0DF2ADA87FBFBD6EC/S1930297500000383a.pdf/are-maximizers-really-unhappy-the-measurement-of-maximizing-tendency.pdf (via secondary summaries)
31. Evangelidis, I., Levav, J., and Simonson, I. (2023). A reexamination of the impact of decision conflict on choice deferral. *Management Science, 69*(5), 2691-2712. https://doi.org/10.1287/mnsc.2022.4484
32. Fitz, N., Kushlev, K., Jagannathan, R., Lewis, T., Paliwal, D., and Ariely, D. (2019). Batching smartphone notifications can improve well-being. *Computers in Human Behavior, 101*, 84-94. https://doi.org/10.1016/j.chb.2019.07.016
33. Gable, S. L., Gonzaga, G. C., and Strachman, A. (2006). Will you be there for me when things go right? Supportive responses to positive event disclosures. *Journal of Personality and Social Psychology, 91*(5), 904-917. https://doi.org/10.1037/0022-3514.91.5.904
34. Gable, S. L., Reis, H. T., Impett, E. A., and Asher, E. R. (2004). What do you do when things go right? The intrapersonal and interpersonal benefits of sharing positive events. *Journal of Personality and Social Psychology, 87*(2), 228-245. https://doi.org/10.1037/0022-3514.87.2.228
35. Gilovich, T., Savitsky, K., and Medvec, V. H. (1998). The illusion of transparency. *Journal of Personality and Social Psychology, 75*(2), 332-346. https://doi.org/10.1037/0022-3514.75.2.332
36. Girme, Y. U., Overall, N. C., and Faingataa, S. (2014). "Date nights" take two: The maintenance function of shared relationship activities. *Personal Relationships, 21*, 125-149. (cited via Harasymchuk et al. 2022)
37. Givi, J., and Kirk, C. P. (2024). Saying no: The negative ramifications from invitation declines are less severe than we think. *Journal of Personality and Social Psychology, 126*(6), 1103-1115. https://doi.org/10.1037/pspi0000443
38. Glockner, A. (2016). The irrational hungry judge effect revisited: Simulations reveal that the magnitude of the effect is overestimated. *Judgment and Decision Making, 11*(6), 601-610. https://doi.org/10.1017/S1930297500004812
39. Gray, C. M., Kou, Y., Battles, B., Hoggatt, J., and Toombs, A. L. (2018). The dark (patterns) side of UX design. *CHI 2018*, 1-14. https://doi.org/10.1145/3173574.3174108
40. Hagger, M. S., Chatzisarantis, N. L. D., et al. (2016). A multilab preregistered replication of the ego-depletion effect. *Perspectives on Psychological Science, 11*(4), 546-573. https://doi.org/10.1177/1745691616652873
41. Harasymchuk, C., Lonn, A., Impett, E. A., and Muise, A. (2022). Relational boredom as an obstacle for engaging in exciting shared activities. *Personal Relationships, 29*(2), 350-365. https://doi.org/10.1111/pere.12421
42. Harasymchuk, C., Walker, D. L., Muise, A., and Impett, E. A. (2021). Planning date nights that promote closeness: The roles of relationship goals and self-expansion. *Journal of Social and Personal Relationships, 38*(5), 1692-1709. https://doi.org/10.1177/02654075211000436
43. Harvey, J. B. (1974). The Abilene paradox: The management of agreement. *Organizational Dynamics, 3*(1), 63-80. https://doi.org/10.1016/0090-2616(74)90005-9
44. Herlocker, J. L., Konstan, J. A., Borchers, A., and Riedl, J. (1999). An algorithmic framework for performing collaborative filtering. *SIGIR 1999*, 230-237. https://doi.org/10.1145/312624.312682
45. Impett, E. A., Gable, S. L., and Peplau, L. A. (2005). Giving up and giving in: The costs and benefits of daily sacrifice in intimate relationships. *Journal of Personality and Social Psychology, 89*(3), 327-344. https://doi.org/10.1037/0022-3514.89.3.327
46. Impett, E. A., Kogan, A., English, T., John, O., Oveis, C., Gordon, A. M., and Keltner, D. (2012). Suppression sours sacrifice: Emotional and relational costs of suppressing emotions in romantic relationships. *Personality and Social Psychology Bulletin, 38*(6), 707-720. https://doi.org/10.1177/0146167212437249
47. Inzlicht, M., and Friese, M. (2019). The past, present, and future of ego depletion. *Social Psychology, 50*(5-6), 370-378. https://doi.org/10.1027/1864-9335/a000398
48. Inzlicht, M., Schmeichel, B. J., and Macrae, C. N. (2014). Why self-control seems (but may not be) limited. *Trends in Cognitive Sciences, 18*(3), 127-133. https://doi.org/10.1016/j.tics.2013.12.009
49. Iyengar, S. S., and Lepper, M. R. (2000). When choice is demotivating: Can one desire too much of a good thing? *Journal of Personality and Social Psychology, 79*(6), 995-1006. https://doi.org/10.1037/0022-3514.79.6.995
50. Jaffe, M., and Greifeneder, R. (2021). This outcome feels right! Subjective evaluations of coin flip outcomes reflect previously stated preferences. *PLOS ONE, 16*(7), e0253751. https://doi.org/10.1371/journal.pone.0253751
51. Jaffe, M., Reutner, L., and Greifeneder, R. (2019). Catalyzing decisions: How a coin flip strengthens affective reactions. *PLOS ONE, 14*(8), e0220736. https://doi.org/10.1371/journal.pone.0220736
52. Keren, G., and Teigen, K. H. (2010). Decisions by coin toss: Inappropriate but fair. *Judgment and Decision Making, 5*(2), 83-101. https://doi.org/10.1017/S1930297500000942
53. Korner, R., and Schutz, A. (2021). Power in romantic relationships: How positional and experienced power are associated with relationship quality. *Journal of Social and Personal Relationships, 38*(9), 2653-2677. https://doi.org/10.1177/02654075211017670
54. Krosnick, J. A., and Alwin, D. F. (1988). A test of the form-resistant correlation hypothesis: Ratings, rankings, and the measurement of values. *Public Opinion Quarterly, 52*(4), 526-538. https://doi.org/10.1086/269128
55. Kumar, A., Killingsworth, M. A., and Gilovich, T. (2014). Waiting for merlot: Anticipatory consumption of experiential and material purchases. *Psychological Science, 25*(10), 1924-1931. https://doi.org/10.1177/0956797614546556
56. Kurzban, R., Duckworth, A., Kable, J. W., and Myers, J. (2013). An opportunity cost model of subjective effort and task performance. *Behavioral and Brain Sciences, 36*(6), 661-679. https://doi.org/10.1017/S0140525X12003196
57. Kushlev, K., Proulx, J., and Dunn, E. W. (2016). "Silence your phones": Smartphone notifications increase inattention and hyperactivity symptoms. *CHI 2016*, 1011-1020. https://doi.org/10.1145/2858036.2858359
58. Le, B. M., and Impett, E. A. (2013). When holding back helps: Suppressing negative emotions during sacrifice feels authentic and is beneficial for highly interdependent people. *Psychological Science, 24*(9), 1809-1815. https://doi.org/10.1177/0956797613475365
59. Le, B. M., Impett, E. A., Lemay, E. P., Muise, A., and Tskhay, K. O. (2018). Communal motivation and well-being in interpersonal relationships: An integrative review and meta-analysis. *Psychological Bulletin, 144*(1), 1-25. https://doi.org/10.1037/bul0000133
60. Levitt, S. D. (2021). Heads or tails: The impact of a coin toss on major life decisions and subsequent happiness. *Review of Economic Studies, 88*(1), 378-405. https://doi.org/10.1093/restud/rdaa016
61. Long, Sun, Dai, Zhang, Zhang, Chen, Hu, and Zhao (2024; initials not verified). The choice overload effect in online recommender systems. *Manufacturing and Service Operations Management.* Summary: https://anderson-review.ucla.edu/as-few-as-three-options-can-be-too-many-for-online-shoppers
62. Lorenz, J., Rauhut, H., Schweitzer, F., and Helbing, D. (2011). How social influence can undermine the wisdom of crowd effect. *PNAS, 108*(22), 9020-9025. https://doi.org/10.1073/pnas.1008636108
63. Lu, L., Yuan, Y. C., and McLeod, P. L. (2012). Twenty-five years of hidden profiles in group decision making: A meta-analysis. *Personality and Social Psychology Review, 16*(1), 54-75. https://doi.org/10.1177/1088868311417243
64. Maier, M., Powell, D., Murchie, P., and Allan, J. (2025). Systematic review of the effects of decision fatigue in healthcare professionals on medical decision-making. *Health Psychology Review, 19*(4), 717-762. https://doi.org/10.1080/17437199.2025.2513916
65. Masthoff, J. (2004). Group modeling: Selecting a sequence of television items to suit a group of viewers. *User Modeling and User-Adapted Interaction, 14*(1), 37-85. https://doi.org/10.1023/B:USER.0000010138.79319.fd
66. Mathur, A., Acar, G., Friedman, M. J., Lucherini, E., Mayer, J., Chetty, M., and Narayanan, A. (2019). Dark patterns at scale: Findings from a crawl of 11K shopping websites. *Proceedings of the ACM on Human-Computer Interaction, 3*(CSCW), 1-32. https://doi.org/10.1145/3359183
67. McShane, B. B., and Bockenholt, U. (2018). Multilevel multivariate meta-analysis with application to choice overload. *Psychometrika, 83*(1), 255-271. https://doi.org/10.1007/s11336-017-9571-z
68. Misuraca, R., Nixon, A. E., Miceli, S., Di Stefano, G., and Scaffidi Abbate, C. (2024). On the advantages and disadvantages of choice: Future research directions in choice overload and its moderators. *Frontiers in Psychology, 15*, 1290359. https://doi.org/10.3389/fpsyg.2024.1290359
69. Muise, A., Harasymchuk, C., Day, L. C., Bacev-Giles, C., Gere, J., and Impett, E. A. (2019). Broadening your horizons: Self-expanding activities promote desire and satisfaction in established romantic relationships. *Journal of Personality and Social Psychology, 116*(2), 237-258. https://doi.org/10.1037/pspi0000148 (Study 3 details via https://www.bps.org.uk/research-digest/try-something-new-together-research-shows-engaging-self-expanding-activities)
70. Murstein, B. I., MacDonald, M. G., and Cerreto, M. (1977). A theory of the effect of exchange-orientation on marriage and friendship. *Journal of Marriage and the Family, 39*, 543-548. (cited via secondary sources)
71. Nash, J. F. (1950). The bargaining problem. *Econometrica, 18*(2), 155-162. https://doi.org/10.2307/1907266
72. Netflix (2017, April 5). Goodbye stars, hello thumbs. https://about.netflix.com/en/news/goodbye-stars-hello-thumbs
73. Patrick, H., Knee, C. R., Canevello, A., and Lonsbary, C. (2007). The role of need fulfillment in relationship functioning and well-being: A self-determination theory perspective. *Journal of Personality and Social Psychology, 92*(3), 434-457. https://doi.org/10.1037/0022-3514.92.3.434
74. Perry, K., Jones, S., Stumpff, J. C., Kruer, R., Czosnowski, L., Kashiwagi, D., and Kara, A. (2024). Decision fatigue in hospital settings: A scoping review. *Journal of Hospital Medicine, 20*(4), 385-395. https://doi.org/10.1002/jhm.13550
75. Peters, B. J., Reis, H. T., and Gable, S. L. (2018). Making the good even better: A review and theoretical model of interpersonal capitalization. *Social and Personality Psychology Compass, 12*(7), e12407. https://doi.org/10.1111/spc3.12407
76. Peters, D., Calvo, R. A., and Ryan, R. M. (2018). Designing for motivation, engagement and wellbeing in digital experience. *Frontiers in Psychology, 9*, 797. https://doi.org/10.3389/fpsyg.2018.00797
77. Polman, E. (2012). Effects of self-other decision making on regulatory focus and choice overload. *Journal of Personality and Social Psychology, 102*(5), 980-993. https://doi.org/10.1037/a0026966
78. Prentice, D. A., and Miller, D. T. (1993). Pluralistic ignorance and alcohol use on campus. *Journal of Personality and Social Psychology, 64*(2), 243-256. https://doi.org/10.1037/0022-3514.64.2.243
79. Preston, C. C., and Colman, A. M. (2000). Optimal number of response categories in rating scales: Reliability, validity, discriminating power, and respondent preferences. *Acta Psychologica, 104*(1), 1-15. https://doi.org/10.1016/S0001-6918(99)00050-5
80. Reissman, C., Aron, A., and Bergen, M. (1993). Shared activities and marital satisfaction: Causal direction and self-expansion versus boredom. *Journal of Social and Personal Relationships, 10*(2), 243-254. https://doi.org/10.1177/026540759301000205
81. Resnick, P., Iacovou, N., Suchak, M., Bergstrom, P., and Riedl, J. (1994). GroupLens: An open architecture for collaborative filtering of netnews. *CSCW 1994*, 175-186. https://doi.org/10.1145/192844.192905
82. Righetti, F., Sakaluk, J. K., Faure, R., and Impett, E. A. (2020). The link between sacrifice and relational and personal well-being: A meta-analysis. *Psychological Bulletin, 146*(10), 900-921. https://doi.org/10.1037/bul0000297
83. Ryan, R. M., and Deci, E. L. (2000). Self-determination theory and the facilitation of intrinsic motivation, social development, and well-being. *American Psychologist, 55*(1), 68-78. https://doi.org/10.1037/0003-066X.55.1.68
84. Savitsky, K., Keysar, B., Epley, N., Carter, T., and Swanson, A. (2011). The closeness-communication bias: Increased egocentrism among friends versus strangers. *Journal of Experimental Social Psychology, 47*(1), 269-273. https://doi.org/10.1016/j.jesp.2010.09.005 (title-level verification)
85. Scheibehenne, B., Greifeneder, R., and Todd, P. M. (2010). Can there ever be too many options? A meta-analytic review of choice overload. *Journal of Consumer Research, 37*(3), 409-425. https://doi.org/10.1086/651235
86. Scheibehenne, B., Mata, J., and Todd, P. M. (2011). Older but not wiser: Predicting a partner's preferences gets worse with age. *Journal of Consumer Psychology, 21*(2), 184-191. https://doi.org/10.1016/j.jcps.2010.08.001
87. Schwartz, B., Ward, A., Monterosso, J., Lyubomirsky, S., White, K., and Lehman, D. R. (2002). Maximizing versus satisficing: Happiness is a matter of choice. *Journal of Personality and Social Psychology, 83*(5), 1178-1197. https://doi.org/10.1037/0022-3514.83.5.1178
88. Shafir, E. (1993). Choosing versus rejecting: Why some options are both better and worse than others. *Memory and Cognition, 21*(4), 546-556. https://doi.org/10.3758/BF03197186
89. Shenhav, A., Musslick, S., Lieder, F., Kool, W., Griffiths, T. L., Cohen, J. D., and Botvinick, M. M. (2017). Toward a rational and mechanistic account of mental effort. *Annual Review of Neuroscience, 40*, 99-124. https://doi.org/10.1146/annurev-neuro-072116-031526
90. Shroff, R., and Vamvourellis, K. (2022). Pretrial release judgments and decision fatigue. *Judgment and Decision Making, 17*(6), 1176-1207. https://doi.org/10.1017/S1930297500009384
91. Silverman, J., and Barasch, A. (2023). On or off track: How (broken) streaks affect consumer decisions. *Journal of Consumer Research, 49*(6), 1095-1117. https://doi.org/10.1093/jcr/ucac029
92. Steffel, M., and Williams, E. F. (2018). Delegating decisions: Recruiting others to make choices we might regret. *Journal of Consumer Research, 44*(5), 1015-1032. https://doi.org/10.1093/jcr/ucx080
93. Su, C., Fern, E. F., and Ye, K. (2003). A temporal dynamic model of spousal family purchase-decision behavior. *Journal of Marketing Research, 40*(3), 268-281. https://www.scinapse.io/papers/2152001943 (findings via secondary summary: https://clutejournals.com/index.php/JABR/article/download/1486/1466/5881)
94. Tran, T. N. T., Atas, M., Felfernig, A., et al. (2019). Towards social choice-based explanations in group recommender systems. *UMAP 2019*, 13-21. (cited via Barile et al. 2023)
95. Tsapelas, I., Aron, A., and Orbuch, T. (2009). Marital boredom now predicts less satisfaction 9 years later. *Psychological Science, 20*(5), 543-545. https://doi.org/10.1111/j.1467-9280.2009.02332.x
96. Tversky, A., and Shafir, E. (1992). Choice under conflict: The dynamics of deferred decision. *Psychological Science, 3*(6), 358-361. https://doi.org/10.1111/j.1467-9280.1992.tb00047.x
97. Vargova, L., Zibrinova, L., and Banik, G. (2020). The way of making choices: Maximizing and satisficing and its relationship to well-being, personality, and self-rumination. *Judgment and Decision Making, 15*(5), 798-806. https://doi.org/10.1017/S1930297500007932
98. Vohs, K. D., Schmeichel, B. J., Lohmann, S., et al. (2021). A multisite preregistered paradigmatic test of the ego-depletion effect. *Psychological Science, 32*(10), 1566-1581. https://doi.org/10.1177/0956797621989733
99. Vorauer, J., and Ratner, R. K. (1996). Who's going to make the first move? Pluralistic ignorance as an impediment to relationship formation. *Journal of Social and Personal Relationships, 13*(4), 483-506. https://doi.org/10.1177/0265407596134001
100. Weinshall-Margel, K., and Shapard, J. (2011). Overlooked factors in the analysis of parole decisions. *PNAS, 108*(42). https://doi.org/10.1073/pnas.1110910108
