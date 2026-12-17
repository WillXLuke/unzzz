# Example multiple-choice question sets

All files use the standard header `question,option a,option b,option c,option d,correct answer`
and can be imported with **Challenges → Import multiple choice as a question set**.

| File | Words | Source word list |
|---|---:|---|
| `cet4-choice.csv` | 4025 | Official 2016 revised CET-4 syllabus entries |
| `cet6-choice.csv` | 5278 | Official 2016 revised CET-4/CET-6 combined list (includes the 1253 CET-6-only entries) |
| `ielts-choice.csv` | 5040 | ECDICT `ielts` tagged entries |

Chinese glosses are adapted from [ECDICT](https://github.com/skywind3000/ECDICT)
(MIT License); three distractors are generated per word from other entries in
the same list. CET word entries follow the official 2016 syllabus list as
extracted by [exam-data/CETVocabulary](https://github.com/exam-data/CETVocabulary).
