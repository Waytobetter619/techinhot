CREATE TABLE company_relations (
  credit_code text NOT NULL,
  parent text NOT NULL,
  member text NOT NULL,
  group_name text NOT NULL,
  share text NOT NULL,
  observed_on date NOT NULL,
  PRIMARY KEY(credit_code,parent,group_name,observed_on)
);
